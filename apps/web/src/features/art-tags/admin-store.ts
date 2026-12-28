import "server-only";

import type { PoolClient } from "pg";

import { assertExhibitionTransition } from "@/features/exhibitions/lifecycle";
import { newId, PreconditionError } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import type { Actor } from "@/features/physical-wall/authorize";
import { chainOutboxEnabled, enqueueNfcBindChainWrites, type NfcBindConflict } from "@/features/blockchain/sale-chain-enqueue";
import { tokenIdFor } from "@/features/blockchain/sale-chain";
import { nfcChainHash } from "@/features/art-tags/admin-queries";
import { REPLACE_NFC_TAG_SIG, REPLACE_REASON_CODES, replaceNfcTagCalldata, type ReplaceReasonCode } from "@/features/art-tags/admin-logic";

/**
 * The writes behind the NFC manager's Revoke and Replace. Each runs inside the
 * caller's transaction, so the tag change, its provenance event, any paused
 * exhibitions, the queued Safe call and the audit line commit together.
 */

type LockedTag = {
  id: string;
  tag_type: string;
  tag_uid: string;
  artwork_id: string | null;
  bound_by: string | null;
  binding_status: string;
};

async function lockTag(client: PoolClient, tagId: string): Promise<LockedTag> {
  const { rows } = await client.query<LockedTag>(
    `select id, tag_type, tag_uid, artwork_id, bound_by, binding_status from art_tags where id = $1 for update`,
    [tagId],
  );
  const tag = rows[0];
  if (!tag) throw new PreconditionError("We couldn't find that tag.");
  if (tag.binding_status === "revoked") throw new PreconditionError("That tag is already revoked.");
  return tag;
}

/** Take a tag off its work for good. The row stays, so its scans and history stay. */
async function retire(client: PoolClient, tag: LockedTag, reason: string, replacedBy: string | null) {
  await client.query(
    `update art_tags
        set binding_status = 'revoked', revoked_at = now(), revoked_reason = $2,
            revoked_artwork_id = coalesce(artwork_id, revoked_artwork_id), replaced_by_tag_id = $3,
            artwork_id = null, bound_at = null
      where id = $1`,
    [tag.id, reason, replacedBy],
  );
}

/**
 * Rule 17: a live physical exhibition must not keep showing a work with no
 * physical binding. Same rule as pauseIfUnbound in art-tags/actions.ts: if no
 * other tag still binds the work, every published physical show of it is
 * paused, one audited transition each. Returns the paused exhibition ids.
 */
export async function pauseShowsIfUnbound(client: PoolClient, artworkId: string, actorId: string): Promise<string[]> {
  const { rows: other } = await client.query(`select 1 from art_tags where artwork_id = $1 limit 1`, [artworkId]);
  if (other.length) return [];
  const { rows: live } = await client.query<{ id: string }>(
    `select e.id from exhibitions e
       join exhibition_artworks ea on ea.exhibition_id = e.id
      where ea.artwork_id = $1 and e.kind = 'physical' and e.status = 'published'
      for update of e`,
    [artworkId],
  );
  if (live.length === 0) return [];
  assertExhibitionTransition("published", "paused");
  for (const { id } of live) {
    await client.query(`update exhibitions set status = 'paused', updated_at = now() where id = $1 and status = 'published'`, [id]);
    await client.query(
      `insert into exhibition_transitions (exhibition_id, from_status, to_status, actor_id) values ($1, 'published', 'paused', $2)`,
      [id, actorId],
    );
  }
  return live.map((e) => e.id);
}

export async function revokeTagIn(client: PoolClient, admin: Actor, input: { tagId: string; reason: string }): Promise<{ paused: string[] }> {
  const tag = await lockTag(client, input.tagId);
  await retire(client, tag, input.reason, null);

  let paused: string[] = [];
  if (tag.artwork_id) {
    // Rules 15 and 43: the revoke is its own append-only provenance event.
    await client.query(
      `insert into provenance_events (id, artwork_id, event_type, actor_id, label, metadata)
       values ($1, $2, 'tag_revoked', $3, $4, $5::jsonb)`,
      [
        newId("prov"),
        tag.artwork_id,
        admin.id,
        `Tag ${tag.id} (${tag.tag_type}) revoked`,
        JSON.stringify({ tagId: tag.id, tagType: tag.tag_type, reason: input.reason }),
      ],
    );
    paused = await pauseShowsIfUnbound(client, tag.artwork_id, admin.id);
  }

  await recordAuditIn(client, {
    actor: admin,
    action: "art_tag.revoked",
    subjectType: "art_tag",
    subjectId: tag.id,
    before: { bindingStatus: tag.binding_status, artworkId: tag.artwork_id },
    after: { bindingStatus: "revoked", artworkId: null, revokedArtworkId: tag.artwork_id, pausedExhibitions: paused },
    justification: input.reason,
  });
  return { paused };
}

export interface ReplaceResult {
  newTagId: string;
  safeActionId: string | null;
  /** The chain will refuse the new chip as queued; tell an admin after commit. */
  bindConflict: NfcBindConflict | null;
}

/**
 * Bible rule 15: put a new chip on the work. The old tag is retired for good
 * (the trigger in 0137 refuses to bind it again), the new one is bound in its
 * place, and the swap is a provenance event of its own.
 *
 * On chain, the old chip's hash can only be moved by the Safe
 * (ArtworkRegistry.replaceNfcTag is onlyAdmin). If the chain has, or is about
 * to have, the old hash, the call is stored in pending_safe_actions with its
 * calldata for a signer; nothing is sent from here. If the chain never heard
 * of the old chip, the new one is queued like any first bind.
 */
export async function replaceTagIn(
  client: PoolClient,
  admin: Actor,
  input: { tagId: string; newTagUid: string; reasonCode: ReplaceReasonCode; reason: string },
  newKeyReference: string,
): Promise<ReplaceResult> {
  const old = await lockTag(client, input.tagId);
  if (old.tag_type !== "nfc") throw new PreconditionError("Only an NFC chip can be replaced here. Revoke a QR tag and have the artist issue a new one.");
  if (!old.artwork_id) throw new PreconditionError("That tag is not on an artwork, so there is nothing to replace. Revoke it instead.");
  const artworkId = old.artwork_id;

  const { rows: taken } = await client.query(`select 1 from art_tags where lower(tag_uid) = $1 limit 1`, [input.newTagUid]);
  if (taken.length) throw new PreconditionError("That chip is already registered. A retired chip can never be used again.");

  const newTagId = newId("tag");
  // Retire first: until it is off the work, the old row still binds it.
  await retire(client, old, input.reason, null);
  await client.query(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, bound_by, key_reference, binding_status, bound_at)
     values ($1, 'nfc', $2, $3, $4, $5, 'bound', now())`,
    [newTagId, input.newTagUid, artworkId, old.bound_by, newKeyReference],
  );
  await client.query(`update art_tags set replaced_by_tag_id = $2 where id = $1`, [old.id, newTagId]);

  await client.query(
    `insert into provenance_events (id, artwork_id, event_type, actor_id, label, metadata)
     values ($1, $2, 'tag_replaced', $3, $4, $5::jsonb)`,
    [
      newId("prov"),
      artworkId,
      admin.id,
      `Tag ${old.id} replaced by ${newTagId} (${input.reasonCode})`,
      JSON.stringify({ oldTagId: old.id, newTagId, reasonCode: input.reasonCode, reason: input.reason }),
    ],
  );

  let safeActionId: string | null = null;
  let bindConflict: NfcBindConflict | null = null;
  const oldHash = nfcChainHash(old.tag_uid);
  const newHash = nfcChainHash(input.newTagUid);
  const tokenId = tokenIdFor(artworkId);
  const { rows: onChain } = oldHash
    ? await client.query(`select 1 from chain_outbox where idempotency_key = $1 and status <> 'dead' limit 1`, [`nfc:${tokenId}:${oldHash}`])
    : { rows: [] };
  if (onChain.length && newHash) {
    safeActionId = newId("safe");
    const args = { tokenId, newHash, reason: REPLACE_REASON_CODES[input.reasonCode], oldHash, oldTagId: old.id, newTagId, artworkId };
    await client.query(
      `insert into pending_safe_actions (id, kind, contract, function_sig, args, calldata, subject_type, subject_id, reason, requested_by)
       values ($1, 'replace_nfc_tag', 'ArtworkRegistry', $2, $3::jsonb, $4, 'art_tag', $5, $6, $7)`,
      [safeActionId, REPLACE_NFC_TAG_SIG, JSON.stringify(args), replaceNfcTagCalldata(tokenId, newHash, input.reasonCode).toLowerCase(), old.id, input.reason, admin.id],
    );
  } else if (chainOutboxEnabled()) {
    bindConflict = await enqueueNfcBindChainWrites(client, artworkId, input.newTagUid);
  }

  await recordAuditIn(client, {
    actor: admin,
    action: "art_tag.replaced",
    subjectType: "art_tag",
    subjectId: old.id,
    before: { bindingStatus: old.binding_status, artworkId, tagUid: old.tag_uid },
    after: { bindingStatus: "revoked", replacedByTagId: newTagId, newTagUid: input.newTagUid, reasonCode: input.reasonCode, safeActionId },
    justification: input.reason,
  });
  return { newTagId, safeActionId, bindConflict };
}
