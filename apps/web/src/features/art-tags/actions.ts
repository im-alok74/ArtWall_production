"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { eq, and, desc, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db/index";
import { expireCatalog } from "@/lib/catalog-cache";
import {
  artTags,
  artTagScans,
  artworks,
  artistProfiles,
  exhibitionArtworks,
  exhibitions,
  exhibitionTransitions,
  provenanceEvents,
} from "@/lib/db/schema";
import * as schema from "@/lib/db/schema";
import { assertExhibitionTransition } from "@/features/exhibitions/lifecycle";
import { limitRequest } from "@/lib/rate-limit";
import {
  attempt,
  inTransaction,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";
import { enqueueNfcBindChainWrites, type NfcBindConflict } from "@/features/blockchain/sale-chain-enqueue";
import { getKmsClient } from "@/lib/blockchain/kms";
import { normaliseNfcUid, verifySunMessage } from "@/lib/blockchain/ntag424";
import { signQrToken, verifyQrToken } from "@/lib/blockchain/qr-signing";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { getActor, hasRole } from "@/features/physical-wall/authorize";

/** `db`, a drizzle transaction, or drizzle over a pg client inside `inTransaction`. */
type Tx = Pick<typeof db, "select" | "update" | "insert">;

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) throw new PreconditionError("Sign in first.");
  return session.user.id;
}

const id = z.string().trim().min(1).max(64);
const createTagSchema = z
  .object({
    tagType: z.enum(["qr", "nfc"]),
    tagUid: z.string({ error: "Enter the tag's UID." }).trim().min(4, "Enter the tag's UID.").max(128),
    artworkId: id.optional(),
  })
  // BC-3.09/3.10: an 'nfc' tag's UID is the chip's real UID (it derives the tag's KMS-diversified
  // keys), stored in one spelling; a 'qr' tag's is a free-text label.
  .transform((v) => (v.tagType === "nfc" ? { ...v, tagUid: normaliseNfcUid(v.tagUid) } : v))
  .refine((v) => v.tagType !== "nfc" || /^[0-9a-f]{14}$/.test(v.tagUid), {
    error: "An NFC tag's UID is 7 bytes: 14 hex characters (e.g. 04:A1:B2:C3:D4:E5:F6).",
  });
const scanSchema = z.object({
  // FE-3.20: a 'qr' tag's tagUid IS its signed Ed25519 token (qr-signing.ts:
  // base64url(JSON [version, tagId, artworkId, issuedAt]) + "." +
  // base64url(64-byte signature)) — comfortably over the 128 chars a bare
  // user-chosen UID needs, so this cap is sized for the real token format,
  // not the plain-UID input createTag's own schema validates at write time.
  tagUid: z.string().trim().min(1).max(512),
  // BC-3.09: present only for an 'nfc' tag's SUN message — the NTAG424's
  // SDM-appended picc_data/cmac query params, hex-encoded.
  piccData: z.string().trim().regex(/^[0-9a-fA-F]*$/).optional(),
  cmac: z.string().trim().regex(/^[0-9a-fA-F]*$/).optional(),
});

const SOLD_WORK = "This work has been sold. Only its owner or an admin can change its tag.";

/**
 * Who may change the tag on an artwork (Bible rules 30 and 43). Before a sale the artist tags
 * their own work. Once it is sold on the platform, the buyer on the still-active order item is
 * the owner of record, and only they or an admin may bind or unbind its tag; the artist no
 * longer can. A work sold offline has no buyer on file, so the artist stays the owner of record.
 * "sold" is only told to the artist; anyone else just gets "not found".
 */
async function bindingAccess(artworkId: string, userId: string): Promise<"ok" | "sold" | "not_found"> {
  const result = await db.execute<{ artist_id: string; buyer_id: string | null }>(sql`
    select a."userId" as artist_id,
           (select o.buyer_id
              from order_items oi
              join orders o on o.id = oi.order_id
             where oi.artwork_id = a.id and oi.active and o.status = 'paid'
             order by o.paid_at desc nulls last
             limit 1) as buyer_id
      from artworks a
     where a.id = ${artworkId}
  `);
  const rows = Array.isArray(result) ? result : (result as { rows?: { artist_id: string; buyer_id: string | null }[] }).rows ?? [];
  const row = rows[0];
  if (!row) return "not_found";
  if ((row.buyer_id ?? row.artist_id) === userId) return "ok";
  if (await isAdmin()) return "ok";
  return row.buyer_id && row.artist_id === userId ? "sold" : "not_found";
}

async function isAdmin(): Promise<boolean> {
  return hasRole(await getActor(), "admin");
}

function bindingDenied(access: "sold" | "not_found", notFound: string): PreconditionError {
  return new PreconditionError(access === "sold" ? SOLD_WORK : notFound);
}

function newId(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Buffer.from(bytes).toString("base64url")}`;
}

export async function getArtTags() {
  return readSafely("getArtTags", [], async () => {
    const userId = await getUserId();
    return db
    .select({
      id: artTags.id,
      tagType: artTags.tagType,
      tagUid: artTags.tagUid,
      artworkId: artTags.artworkId,
      scanCount: artTags.scanCount,
      boundAt: artTags.boundAt,
      artworkTitle: artworks.title,
      artworkIsPublic: artworks.isPublic,
    })
    .from(artTags)
    .leftJoin(artworks, eq(artTags.artworkId, artworks.id))
    .where(eq(artTags.boundBy, userId))
    .orderBy(desc(artTags.createdAt));
  });
}

/**
 * BC-3.13: provisioning workflow. Creating a tag row now mints a KMS key
 * reference for 'nfc' tags (never raw key bytes — see kms.ts) and a signed
 * Ed25519 QR token for 'qr' tags (qr-signing.ts) up front, so `tagUid` is no
 * longer a bare user-chosen string by the time a tag can ever be scanned —
 * it is either an NTAG424 UID whose SUN messages this server can verify
 * cryptographically (BC-3.09), or a server-signed QR token (BC-3.11).
 * `bindingStatus` starts at 'provisioned' (not 'bound') until an artwork is
 * actually attached via bindTagToArtwork.
 */
export async function createTag(raw: z.input<typeof createTagSchema>): Promise<Result<string>> {
  return attempt("createTag", async () => {
    const input = parseInput(createTagSchema, raw);
    const userId = await getUserId();
    if (input.artworkId) {
      const access = await bindingAccess(input.artworkId, userId);
      if (access !== "ok") throw bindingDenied(access, "Artwork not found");
    }
    const [taken] = await db
      .select({ id: artTags.id })
      .from(artTags)
      // lower(): NFC tags registered before UIDs were normalised may be stored in capitals.
      .where(input.tagType === "nfc" ? sql`lower(${artTags.tagUid}) = ${input.tagUid}` : eq(artTags.tagUid, input.tagUid));
    if (taken) throw new PreconditionError("That tag UID is already registered.");

    const tagId = newId("tag");

    let keyReference: string | null = null;
    let tagUid = input.tagUid;
    if (input.tagType === "nfc") {
      // BC-3.10: provision a KMS key reference for this tag's diversified
      // AES-128 keys. The physical NTAG424 chip's keys are written through
      // the HSM/KMS at the point of physically provisioning the chip (an
      // ops/hardware step outside this server); this call records which KMS
      // reference governs that tag's crypto from here on.
      keyReference = await getKmsClient().provisionKeyReference(Buffer.from(input.tagUid, "hex"));
    } else {
      // BC-3.11: a QR tag's "uid" becomes a server-signed token, not the
      // raw string the operator typed in — a plain unsigned string can no
      // longer be presented as a valid tag identity.
      tagUid = signQrToken(tagId, input.artworkId ?? "");
    }

    const secondTag = await inTransaction(async (client) => {
      await client.query(
        // Same invariant as unbindTag: no artwork, no bound_at.
        `insert into art_tags (id, tag_type, tag_uid, artwork_id, bound_by, key_reference, binding_status, bound_at)
         values ($1, $2, $3, $4, $5, $6, $7, case when $4::text is null then null else now() end)`,
        [tagId, input.tagType, tagUid, input.artworkId ?? null, userId, keyReference, input.artworkId ? "bound" : "provisioned"],
      );
      // Rule 43: a tag created onto a work is a binding, and lands in provenance the same way
      // bindTagToArtwork's does.
      if (input.artworkId) {
        await drizzle(client, { schema }).insert(provenanceEvents).values({
          id: newId("prov"),
          artworkId: input.artworkId,
          eventType: "bound",
          actorId: userId,
          label: `Tag ${tagId} (${input.tagType}) bound to artwork`,
          metadata: { tagId, tagType: input.tagType },
        });
      }
      return input.tagType === "nfc" && input.artworkId ? enqueueNfcBindChainWrites(client, input.artworkId, tagUid) : null;
    });
    if (secondTag && input.artworkId) await alertNfcBindConflict(input.artworkId, tagId, secondTag);

    revalidatePath("/studio/tags");
    return tagId;
  });
}

/**
 * The app's binding and the chain now disagree, and only an admin can settle it, so tell them once
 * (alertAdmins dedupes on the key). The queued write will end up dead on the Chain writes page.
 */
function alertNfcBindConflict(artworkId: string, tagId: string, conflict: NfcBindConflict) {
  if (conflict.kind === "moved") {
    return alertAdmins(
      `chain.nfc-moved-tag:${conflict.key}`,
      "An NFC tag was moved to a different artwork",
      `Tag ${tagId} is now bound to artwork ${artworkId} in the app, but the chain already ties this chip to another artwork (token ${conflict.fromTokenId}), and a chip never moves on chain. Check whether the tag was re-used by mistake or the label was swapped. If the chip really belongs here, the Safe must first replace the other artwork's tag (replaceNfcTag on ArtworkRegistry, rule 15); the chip then stays retired, so this artwork needs a new chip.`,
    );
  }
  return alertAdmins(
    `chain.nfc-second-tag:${conflict.key}`,
    "A second NFC tag was bound to an artwork already tagged on chain",
    `Artwork ${artworkId} is now bound to tag ${tagId} in the app, but the chain keeps its first tag. If the old chip was damaged, lost or tampered with, the Safe records the swap with replaceNfcTag(tokenId, newHash, reason) on ArtworkRegistry (rule 15; the hash is in the dead nfc_bind row on the Chain writes page). The old chip is then retired for good.`,
  );
}

export async function bindTagToArtwork(tagId: string, artworkId: string): Promise<Result> {
  return attempt("bindTagToArtwork", async () => {
    const input = parseInput(z.object({ tagId: id, artworkId: id }), { tagId, artworkId });
    const userId = await getUserId();
    const [tag] = await db.select().from(artTags).where(eq(artTags.id, input.tagId));
    if (!tag || (tag.boundBy !== userId && !(await isAdmin()))) throw new PreconditionError("Tag not found");
    if (tag.bindingStatus === "revoked") {
      throw new PreconditionError("This tag has been revoked and cannot be bound.");
    }

    // Moving the tag off a work unbinds that work, so the same owner rule applies to it.
    if (tag.artworkId && tag.artworkId !== input.artworkId) {
      const from = await bindingAccess(tag.artworkId, userId);
      if (from !== "ok") throw bindingDenied(from, "Tag not found");
    }
    // Only to a work you may tag: a scan shows whatever the tag is bound to.
    const access = await bindingAccess(input.artworkId, userId);
    if (access !== "ok") throw bindingDenied(access, "Artwork not found");

    // Re-pointing a tag unbinds the work it held before: read it, move the tag, pause
    // that work's live shows and queue the chain writes in one transaction.
    const { paused, secondTag } = await inTransaction(async (client) => {
      const tx = drizzle(client, { schema });
      const [before] = await tx.select({ artworkId: artTags.artworkId }).from(artTags).where(eq(artTags.id, input.tagId));
      await tx
        .update(artTags)
        .set({ artworkId: input.artworkId, boundAt: new Date(), bindingStatus: "bound" })
        .where(eq(artTags.id, input.tagId));
      const moved = before?.artworkId && before.artworkId !== input.artworkId ? before.artworkId : null;
      if (moved) await recordUnbound(tx, moved, input.tagId, tag.tagType, userId);
      const paused = moved ? await pauseIfUnbound(tx, moved, userId) : [];
      // Only a physical chip goes on chain; a QR token can be copied.
      const secondTag = tag.tagType === "nfc" ? await enqueueNfcBindChainWrites(client, input.artworkId, tag.tagUid) : null;
      return { paused, secondTag };
    });
    revalidatePaused(paused);
    if (secondTag) await alertNfcBindConflict(input.artworkId, input.tagId, secondTag);

    // BC-3.13: the binding event lands in append-only provenance — the same
    // table BC-3.08's on-chain anchoring and coa/actions.ts's mint-commitment
    // events use, so an artwork's physical-binding history and its
    // blockchain history live in one auditable timeline.
    await db.insert(provenanceEvents).values({
      id: newId("prov"),
      artworkId: input.artworkId,
      eventType: "bound",
      actorId: userId,
      label: `Tag ${input.tagId} (${tag.tagType}) bound to artwork`,
      metadata: { tagId: input.tagId, tagType: tag.tagType },
    });

    revalidatePath("/studio/tags");
    return null;
  });
}

export async function unbindTag(tagId: string): Promise<Result> {
  return attempt("unbindTag", async () => {
    const tag = parseInput(id, tagId);
    const userId = await getUserId();
    const [found] = await db
      .select({ artworkId: artTags.artworkId, boundBy: artTags.boundBy })
      .from(artTags)
      .where(eq(artTags.id, tag));
    if (!found) throw new PreconditionError("Tag not found");
    if (found.artworkId) {
      const access = await bindingAccess(found.artworkId, userId);
      if (access !== "ok") throw bindingDenied(access, "Tag not found");
    } else if (found.boundBy !== userId && !(await isAdmin())) {
      throw new PreconditionError("Tag not found");
    }

    const paused = await db.transaction(async (tx) => {
      // Read the artwork before the unbind clears it.
      const [before] = await tx
        .select({ artworkId: artTags.artworkId, tagType: artTags.tagType })
        .from(artTags)
        .where(eq(artTags.id, tag));
      if (!before) throw new PreconditionError("Tag not found");

      // Back to 'provisioned' (its keys or signed token are still good), so the row stops reading
      // as bound and its binding level drops to B0. A revoked tag stays revoked.
      await tx
        .update(artTags)
        .set({
          artworkId: null,
          boundAt: null,
          bindingStatus: sql`case when ${artTags.bindingStatus} = 'revoked' then 'revoked' else 'provisioned' end`,
        })
        .where(eq(artTags.id, tag));
      if (!before.artworkId) return [];
      await recordUnbound(tx, before.artworkId, tag, before.tagType, userId);
      return pauseIfUnbound(tx, before.artworkId, userId);
    });

    revalidatePaused(paused);
    revalidatePath("/studio/tags");
    return null;
  });
}

/** Rule 43: provenance is append-only, so an unbind is an event of its own, never an erased bind. */
async function recordUnbound(tx: Tx, artworkId: string, tagId: string, tagType: string, actorId: string) {
  await tx.insert(provenanceEvents).values({
    id: newId("prov"),
    artworkId,
    eventType: "unbound",
    actorId,
    label: `Tag ${tagId} (${tagType}) unbound from artwork`,
    metadata: { tagId, tagType },
  });
}

/**
 * After a tag stops binding `artworkId`: if no other tag still binds it, pause
 * every published physical exhibition showing it (one audited transition each).
 * Returns the paused exhibition ids. Runs inside the caller's transaction.
 */
async function pauseIfUnbound(tx: Tx, artworkId: string, actorId: string): Promise<string[]> {
  const [other] = await tx.select({ id: artTags.id }).from(artTags).where(eq(artTags.artworkId, artworkId)).limit(1);
  if (other) return [];

  // A live physical exhibition must not keep showing a work with no physical binding.
  const live = await tx
    .select({ id: exhibitions.id })
    .from(exhibitions)
    .innerJoin(exhibitionArtworks, eq(exhibitionArtworks.exhibitionId, exhibitions.id))
    .where(
      and(eq(exhibitionArtworks.artworkId, artworkId), eq(exhibitions.kind, "physical"), eq(exhibitions.status, "published"))
    );
  assertExhibitionTransition("published", "paused");
  for (const { id: exhibitionId } of live) {
    await tx
      .update(exhibitions)
      .set({ status: "paused", updatedAt: new Date() })
      .where(and(eq(exhibitions.id, exhibitionId), eq(exhibitions.status, "published")));
    await tx.insert(exhibitionTransitions).values({ exhibitionId, fromStatus: "published", toStatus: "paused", actorId });
  }
  return live.map((e) => e.id);
}

function revalidatePaused(paused: string[]) {
  if (paused.length === 0) return;
  expireCatalog();
  revalidatePath("/studio/exhibitions");
  for (const exhibitionId of paused) revalidatePath(`/exhibitions/${exhibitionId}`);
}

/**
 * Public: resolve a tag scan, verifying the cryptographic proof of identity
 * before ever showing binding info (BC-3.09, BC-3.11, BC-3.12).
 *
 *   - 'nfc' tags: `piccData`/`cmac` must be present (the NTAG424's SDM
 *     message) and verify against that tag's KMS-diversified keys, with a
 *     strictly-increasing counter (no replay). `tagUid` is used only to
 *     look up which row's keys to check against — the identity claim itself
 *     is the verified UID recovered from picc_data, not the URL path.
 *   - 'qr' tags: `tagUid` (really a signed Ed25519 token minted by
 *     createTag, see qr-signing.ts) must verify; a plain unsigned string no
 *     longer resolves to anything (BC-3.11).
 *
 * Takes no caller-supplied ip/ua (those were spoofable client input on a
 * public action) and reads the request itself. A scan counts at most once per
 * IP per tag per 10 minutes, so a reload or a scripted loop cannot inflate
 * scan_count (FE-2.11 cleanup, same commit as the privacy fix below).
 *
 * FE-3.20: the return is a discriminated `status` rather than a bare
 * null/object, so the scan page can tell apart three security-distinct
 * outcomes that must never be conflated: an unregistered uid ("not_found",
 * a real 404), a registered tag whose signature/CMAC failed to verify —
 * bad signature, replay, or a malformed scan — ("unverified", never treated
 * as a successful scan), and a cryptographically verified scan ("verified",
 * which may still carry no public artwork — that unbound/private distinction
 * stays collapsed per FE-2.11, a privacy decision on an orthogonal axis from
 * verification status).
 */
export type TagScanResult =
  | { status: "not_found" }
  | { status: "unverified"; reason: "bad_signature" | "replay" | "malformed" }
  | { status: "verified"; tagId: string; artwork: ResolvedTagArtwork | null };

interface ResolvedTagArtwork {
  id: string;
  title: string;
  imageUrl: string | null;
  medium: string | null;
  year: number | null;
  artistName: string;
  artistHandle: string;
}

export async function resolveTagScan(
  tagUid: string,
  sun?: { piccData?: string; cmac?: string },
): Promise<TagScanResult> {
  return readSafely("resolveTagScan", { status: "not_found" }, () =>
    recordScan(parseInput(scanSchema, { tagUid, piccData: sun?.piccData, cmac: sun?.cmac })),
  );
}

async function recordScan({ tagUid, piccData, cmac }: z.infer<typeof scanSchema>): Promise<TagScanResult> {
  const [tag] = await db
    .select({
      id: artTags.id,
      tagUid: artTags.tagUid,
      artworkId: artTags.artworkId,
      tagType: artTags.tagType,
      keyReference: artTags.keyReference,
      sunCounterLastSeen: artTags.sunCounterLastSeen,
      bindingStatus: artTags.bindingStatus,
    })
    .from(artTags)
    // A chip may send its UID in capitals; NFC UIDs are stored normalised.
    .where(inArray(artTags.tagUid, [tagUid, normaliseNfcUid(tagUid)]));
  if (!tag) return { status: "not_found" };
  if (tag.bindingStatus === "revoked") return { status: "not_found" };

  let verifiedCounter: number | null = null;

  if (tag.tagType === "nfc") {
    // BC-3.09: an NFC tag requires a real SUN message — no picc_data/cmac
    // means this is not a genuine scan of the chip (e.g. someone copied the
    // bare URL), so it must not resolve.
    if (!piccData || !cmac || !tag.keyReference) {
      return { status: "unverified", reason: "malformed" };
    }
    const metaReadKey = await getKmsClient().deriveTagKey(tag.keyReference, Buffer.from(tag.tagUid, "hex"), "meta");
    const macReadKey = await getKmsClient().deriveTagKey(tag.keyReference, Buffer.from(tag.tagUid, "hex"), "mac");
    const verdict = verifySunMessage({
      metaReadKey,
      macReadKey,
      piccDataHex: piccData,
      cmacHex: cmac,
      lastSeenCounter: tag.sunCounterLastSeen,
    });
    if (!verdict.ok) {
      // bad CMAC, replay, or malformed — never treated as a successful scan
      return { status: "unverified", reason: verdict.reason === "bad_cmac" ? "bad_signature" : verdict.reason };
    }
    verifiedCounter = verdict.readCounter;
  } else {
    // BC-3.11: tagUid for a 'qr' tag is the server-signed token itself.
    const verdict = verifyQrToken(tagUid);
    if (!verdict.ok) {
      return { status: "unverified", reason: verdict.reason === "bad_signature" ? "bad_signature" : "malformed" };
    }
  }

  const h = await headers();
  const fresh = await limitRequest(
    `tag-scan:${tag.id}`,
    { limit: 1, windowMs: 10 * 60 * 1000 },
    null,
    h
  );
  if (fresh.ok) {
    // No IP or user agent is kept: a scan row is only "this tag was verified at
    // this time". The rate limit above still keys off the request headers.
    await db.insert(artTagScans).values({ id: newId("tscan"), tagId: tag.id });
    await db
      .update(artTags)
      .set({ scanCount: sql`scan_count + 1` })
      .where(eq(artTags.id, tag.id));
  }

  // BC-3.09: persist the verified SUN counter on every successful
  // verification (not just the rate-limited/"counted" scans above) — the
  // anti-replay guarantee depends on this always advancing, independent of
  // whether this particular scan bumped the user-facing scan_count.
  if (verifiedCounter !== null) {
    await db
      .update(artTags)
      .set({ sunCounterLastSeen: verifiedCounter })
      .where(eq(artTags.id, tag.id));
  }

  if (!tag.artworkId) return { status: "verified", tagId: tag.id, artwork: null };

  const [artwork] = await db
    .select({
      id: artworks.id,
      title: artworks.title,
      imageUrl: artworks.imageUrl,
      medium: artworks.medium,
      year: artworks.year,
      artistName: artistProfiles.displayName,
      artistHandle: artistProfiles.handle,
    })
    .from(artworks)
    .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
    // A scan must not reveal a private work or an unpublished artist.
    .where(
      and(
        eq(artworks.id, tag.artworkId),
        eq(artworks.isPublic, true),
        eq(artistProfiles.published, true)
      )
    );

  // FE-2.11: a bound-but-private work and an unbound tag must look identical
  // to the caller — neither "artwork" nor "owner" is revealed either way, so
  // the `private` flag that used to distinguish them is gone. The page shows
  // one generic message for both (both are "verified" with artwork: null).
  return { status: "verified", tagId: tag.id, artwork: artwork ?? null };
}
