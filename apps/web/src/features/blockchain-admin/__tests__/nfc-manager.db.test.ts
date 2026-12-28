import { createCipheriv, randomBytes } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi } from "viem";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { replaceTag, revokeTag } from "@/features/blockchain-admin/actions/nfc";
import { bindTagToArtwork, createTag, resolveTagScan } from "@/features/art-tags/actions";
import { replaceNfcTagCalldata } from "@/features/art-tags/admin-logic";
import { getTagDetail, searchTags } from "@/features/art-tags/admin-queries";
import { nfcUidCommitment, tokenIdFor } from "@/features/blockchain/sale-chain";
import { computeBindingLevel } from "@/features/policy/levels";
import { getKmsClient } from "@/lib/blockchain/kms";
import { aesCmac } from "@/lib/blockchain/ntag424";
import NfcTagsPage from "@/app/physical-wall/admin/console/blockchain-admin/nfc/page";
import NfcTagDetailPage from "@/app/physical-wall/admin/console/blockchain-admin/nfc/[tagId]/page";

// The Revoke/Replace forms call useRouter; the shared setup mock of next/navigation does not define it.
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

/**
 * The Blockchain Admin NFC manager against a real database: revoke, replace
 * (Bible rule 15), the tamper alert threshold, role gating and the pages.
 */
const KEY = "test-nfc-hash-key-at-least-32-characters";
const ALERT_TO = `betest-nfc-tamper-${randomBytes(3).toString("hex")}@example.test`;
const outboxKeys: string[] = [];

beforeEach(() => {
  vi.stubEnv("CHAIN_NFC_HASH_KEY", KEY);
  vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false");
  vi.stubEnv("ADMIN_EMAILS", ALERT_TO);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await q(`delete from chain_outbox where idempotency_key = any($1::text[])`, [outboxKeys]);
  await q(`delete from pw_notifications where recipient = $1`, [ALERT_TO]);
  await purgeTestData();
});

const hexUid = () => `04${randomBytes(6).toString("hex")}`;

/* Real NTAG424 SUN messages, as in resolve-tag-scan.db.test.ts. */
function deriveSdmSessionKey(masterKey: Buffer, uid: Uint8Array, counter: Uint8Array): Buffer {
  const input = new Uint8Array(2 + 2 + uid.length + counter.length);
  input.set([0x3c, 0xc3], 0);
  input.set([0x00, 0x01], 2);
  input.set(uid, 4);
  input.set(counter, 4 + uid.length);
  return Buffer.from(aesCmac(masterKey, input));
}

async function realSun(keyReference: string, uidHex: string, counter: number) {
  const uid = Buffer.from(uidHex, "hex");
  const kms = getKmsClient();
  const metaReadKey = await kms.deriveTagKey(keyReference, uid, "meta");
  const macReadKey = await kms.deriveTagKey(keyReference, uid, "mac");
  const counterBytes = new Uint8Array([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);
  const plain = Buffer.alloc(16);
  plain[0] = 0xc7;
  plain.set(uid, 1);
  plain.set(counterBytes, 8);
  const cipher = createCipheriv("aes-128-cbc", metaReadKey, Buffer.alloc(16));
  cipher.setAutoPadding(false);
  const piccData = Buffer.concat([cipher.update(plain), cipher.final()]).toString("hex");
  const sessionKey = deriveSdmSessionKey(macReadKey, uid, counterBytes);
  const input = new Uint8Array(uid.length + counterBytes.length);
  input.set(uid, 0);
  input.set(counterBytes, uid.length);
  const fullMac = aesCmac(sessionKey, input);
  const truncated = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) truncated[i] = fullMac[2 * i + 1];
  return { piccData, cmac: truncated.toString("hex") };
}

interface Seeded {
  artist: TestUser;
  artworkId: string;
  title: string;
  tagId: string;
  uid: string;
  keyReference: string;
  exhibitionId: string;
}

/** A published artist's work with one bound NFC chip and one live physical show. */
async function seed(): Promise<Seeded> {
  const artist = await makeUser("artist");
  await makeProfile(artist.id, { published: true });
  const title = `Monsoon study ${randomBytes(3).toString("hex")}`;
  const artworkId = await makeArtwork(artist.id, { isPublic: true, title });
  const tagId = tid("tag");
  const uid = hexUid();
  const keyReference = await getKmsClient().provisionKeyReference(Buffer.from(uid, "hex"));
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, bound_by, key_reference, binding_status, bound_at)
     values ($1, 'nfc', $2, $3, $4, $5, 'bound', now())`,
    [tagId, uid, artworkId, artist.id, keyReference],
  );
  const exhibitionId = tid("exh");
  await q(`insert into exhibitions (id, user_id, title, status, kind) values ($1, $2, 'Live show', 'published', 'physical')`, [exhibitionId, artist.id]);
  await q(`insert into exhibition_artworks (exhibition_id, artwork_id) values ($1, $2)`, [exhibitionId, artworkId]);
  return { artist, artworkId, title, tagId, uid, keyReference, exhibitionId };
}

async function blockchainAdmin() {
  const admin = await makeUser("admin");
  await grantTestAdminRole(admin.id, "blockchain_admin");
  actAs(admin);
  return admin;
}

const tagRow = (id: string) =>
  q<{ binding_status: string; artwork_id: string | null; revoked_artwork_id: string | null; replaced_by_tag_id: string | null; revoked_reason: string | null }>(
    `select binding_status, artwork_id, revoked_artwork_id, replaced_by_tag_id, revoked_reason from art_tags where id = $1`,
    [id],
  ).then((r) => r[0]);

describe("NFC manager: revoke", () => {
  it("revokes with a reason: provenance event, live shows paused, audited, and scans then say revoked", async () => {
    const s = await seed();
    const admin = await blockchainAdmin();

    expect(await revokeTag({ tagId: s.tagId, reason: "" })).toMatchObject({ ok: false }); // a reason is required
    const r = await revokeTag({ tagId: s.tagId, reason: "Chip reported cut from the frame" });
    expect(r).toEqual({ ok: true, data: { paused: [s.exhibitionId] } });

    expect(await tagRow(s.tagId)).toEqual({
      binding_status: "revoked",
      artwork_id: null,
      revoked_artwork_id: s.artworkId,
      replaced_by_tag_id: null,
      revoked_reason: "Chip reported cut from the frame",
    });
    const [exh] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [s.exhibitionId]);
    expect(exh.status).toBe("paused");
    const transitions = await q(`select 1 from exhibition_transitions where exhibition_id = $1 and to_status = 'paused' and actor_id = $2`, [s.exhibitionId, admin.id]);
    expect(transitions).toHaveLength(1);

    const prov = await q<{ actor_id: string; metadata: { tagId: string; reason: string } }>(
      `select actor_id, metadata from provenance_events where artwork_id = $1 and event_type = 'tag_revoked'`,
      [s.artworkId],
    );
    expect(prov).toHaveLength(1);
    expect(prov[0]).toMatchObject({ actor_id: admin.id, metadata: { tagId: s.tagId, reason: "Chip reported cut from the frame" } });

    const audit = await q<{ actor_id: string; justification: string; before: { artworkId: string }; after: { bindingStatus: string } }>(
      `select actor_id, justification, before, after from pw_audit_log where subject_id = $1 and action = 'art_tag.revoked'`,
      [s.tagId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: admin.id, justification: "Chip reported cut from the frame", before: { artworkId: s.artworkId }, after: { bindingStatus: "revoked" } });

    // The work no longer counts as physically bound (rule 17).
    expect(await computeBindingLevel(s.artworkId)).toBe("B0");

    // A real scan of the chip now shows the revoked state, and the scan is kept.
    const sun = await realSun(s.keyReference, s.uid, 1);
    expect(await resolveTagScan(s.uid, sun)).toEqual({ status: "revoked" });
    const scans = await q<{ verified: boolean; reason: string; ip_address: string | null; user_agent: string | null }>(
      `select verified, reason, ip_address, user_agent from art_tag_scans where tag_id = $1`,
      [s.tagId],
    );
    expect(scans).toEqual([{ verified: false, reason: "revoked", ip_address: null, user_agent: null }]);

    // Revoked is final.
    expect(await revokeTag({ tagId: s.tagId, reason: "again, by mistake" })).toMatchObject({ ok: false, error: expect.stringContaining("already revoked") });
    actAs(s.artist);
    expect((await bindTagToArtwork(s.tagId, s.artworkId)).ok).toBe(false);
    await expect(q(`update art_tags set binding_status = 'bound', artwork_id = $2, bound_at = now() where id = $1`, [s.tagId, s.artworkId])).rejects.toThrow(/revoked tag cannot be bound/);
  });
});

describe("NFC manager: replace (rule 15)", () => {
  it("retires the old chip for good, binds the new one and queues the Safe's replaceNfcTag with calldata", async () => {
    const s = await seed();
    const tokenId = tokenIdFor(s.artworkId);
    const oldHash = nfcUidCommitment(s.uid, KEY);
    // The chain already holds the old chip.
    const oldKey = `nfc:${tokenId}:${oldHash}`;
    outboxKeys.push(oldKey);
    await q(
      `insert into chain_outbox (id, idempotency_key, kind, payload, status) values ($1, $2, 'nfc_bind', $3::jsonb, 'confirmed')`,
      [tid("cob"), oldKey, JSON.stringify({ tokenId, nfcTagUidHash: oldHash })],
    );
    const admin = await blockchainAdmin();
    const newUid = hexUid();
    const spaced = newUid.toUpperCase().match(/../g)!.join(":");

    expect(await replaceTag({ tagId: s.tagId, newTagUid: "nope", reasonCode: "damaged", reason: "Chip cracked in transit" })).toMatchObject({ ok: false });
    const r = await replaceTag({ tagId: s.tagId, newTagUid: spaced, reasonCode: "damaged", reason: "Chip cracked in transit" });
    if (!r.ok) throw new Error(r.error);
    const { newTagId, safeActionId } = r.data;
    expect(safeActionId).toBeTruthy();

    expect(await tagRow(s.tagId)).toMatchObject({ binding_status: "revoked", artwork_id: null, revoked_artwork_id: s.artworkId, replaced_by_tag_id: newTagId });
    const [fresh] = await q<{ tag_uid: string; artwork_id: string; binding_status: string; has_key: boolean; bound_by: string }>(
      `select tag_uid, artwork_id, binding_status, key_reference is not null as has_key, bound_by from art_tags where id = $1`,
      [newTagId],
    );
    expect(fresh).toEqual({ tag_uid: newUid, artwork_id: s.artworkId, binding_status: "bound", has_key: true, bound_by: s.artist.id });

    // The pending Safe call, with calldata the Safe can paste as is.
    const newHash = nfcUidCommitment(newUid, KEY);
    const [action] = await q<{ kind: string; status: string; contract: string; function_sig: string; calldata: string; subject_id: string; requested_by: string; args: { tokenId: string; newHash: string; reason: number } }>(
      `select kind, status, contract, function_sig, calldata, subject_id, requested_by, args from pending_safe_actions where id = $1`,
      [safeActionId],
    );
    expect(action).toMatchObject({ kind: "replace_nfc_tag", status: "pending", contract: "ArtworkRegistry", function_sig: "replaceNfcTag(uint256,bytes32,uint8)", subject_id: s.tagId, requested_by: admin.id });
    expect(action.calldata).toBe(replaceNfcTagCalldata(tokenId, newHash, "damaged"));
    const decoded = decodeFunctionData({ abi: parseAbi(["function replaceNfcTag(uint256 tokenId, bytes32 newHash, uint8 reason)"]), data: action.calldata as `0x${string}` });
    expect(decoded.args).toEqual([BigInt(tokenId), newHash, 1]);
    expect(action.args).toMatchObject({ tokenId, newHash, reason: 1 });

    const prov = await q(`select 1 from provenance_events where artwork_id = $1 and event_type = 'tag_replaced'`, [s.artworkId]);
    expect(prov).toHaveLength(1);
    const audit = await q<{ justification: string }>(`select justification from pw_audit_log where subject_id = $1 and action = 'art_tag.replaced'`, [s.tagId]);
    expect(audit).toEqual([{ justification: "Chip cracked in transit" }]);

    // The work stays bound, so its live show keeps running.
    const [exh] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [s.exhibitionId]);
    expect(exh.status).toBe("published");

    // The new chip scans as the work; the old one shows revoked.
    const [k] = await q<{ key_reference: string }>(`select key_reference from art_tags where id = $1`, [newTagId]);
    const scan = await resolveTagScan(newUid, await realSun(k.key_reference, newUid, 1));
    expect(scan).toMatchObject({ status: "verified", tagId: newTagId, artwork: { id: s.artworkId } });
    expect(await resolveTagScan(s.uid, await realSun(s.keyReference, s.uid, 1))).toEqual({ status: "revoked" });

    // The old chip can never come back: not replaced again, not re-registered, not rebound.
    expect(await replaceTag({ tagId: s.tagId, newTagUid: hexUid(), reasonCode: "other", reason: "second try" })).toMatchObject({ ok: false });
    expect(await replaceTag({ tagId: newTagId, newTagUid: s.uid, reasonCode: "other", reason: "put the old chip back" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("retired chip"),
    });
    actAs(s.artist);
    expect(await createTag({ tagType: "nfc", tagUid: s.uid })).toMatchObject({ ok: false, error: expect.stringContaining("already registered") });
  });
});

describe("NFC manager: tamper alerts", () => {
  it("stores every rejected scan with its reason and raises exactly one alert on the 4th bad scan in 24 hours", async () => {
    const s = await seed();
    const bad = async () => {
      const sun = await realSun(s.keyReference, s.uid, 7);
      return resolveTagScan(s.uid, { piccData: sun.piccData, cmac: "00".repeat(8) });
    };
    const alerts = () =>
      q<{ n: number }>(`select count(*)::int as n from pw_notifications where recipient = $1 and dedupe_key like $2`, [ALERT_TO, `nfc.tamper:${s.tagId}:%`]).then(
        (r) => r[0].n,
      );

    // A copied bare URL is malformed: stored, but not a sign of tampering.
    expect(await resolveTagScan(s.uid)).toEqual({ status: "unverified", reason: "malformed" });
    for (let i = 0; i < 3; i++) expect(await bad()).toEqual({ status: "unverified", reason: "bad_signature" });
    expect(await alerts()).toBe(0);

    expect(await bad()).toEqual({ status: "unverified", reason: "bad_signature" });
    expect(await alerts()).toBe(1);
    await bad();
    expect(await alerts()).toBe(1);

    const scans = await q<{ verified: boolean; reason: string; n: number }>(
      `select verified, reason, count(*)::int as n from art_tag_scans where tag_id = $1 and ip_address is null and user_agent is null group by 1, 2 order by 2`,
      [s.tagId],
    );
    expect(scans).toEqual([
      { verified: false, reason: "bad_signature", n: 5 },
      { verified: false, reason: "malformed", n: 1 },
    ]);
    // Failed scans never lift the work to B3 (a verified scan).
    expect(await computeBindingLevel(s.artworkId)).toBe("B2");

    const detail = await getTagDetail(s.tagId);
    expect(detail).toMatchObject({ tampered: true, tamperScans24h: 5, scanTotal: 6 });
    const found = await searchTags({ q: s.title, status: undefined, page: 1 });
    expect(found.rows.map((r) => [r.id, r.tampered])).toEqual([[s.tagId, true]]);
  });
});

describe("NFC manager: role gating", () => {
  it("refuses other admin roles and artists, and writes nothing", async () => {
    const s = await seed();
    const finance = await makeUser("admin");
    await grantTestAdminRole(finance.id, "finance_admin");

    for (const who of [finance, s.artist]) {
      actAs(who);
      expect((await revokeTag({ tagId: s.tagId, reason: "Not my call to make" })).ok).toBe(false);
      expect((await replaceTag({ tagId: s.tagId, newTagUid: hexUid(), reasonCode: "lost", reason: "Not my call to make" })).ok).toBe(false);
    }

    expect(await tagRow(s.tagId)).toMatchObject({ binding_status: "bound", artwork_id: s.artworkId, replaced_by_tag_id: null });
    expect(await q(`select 1 from art_tags where artwork_id = $1`, [s.artworkId])).toHaveLength(1);
    expect(await q(`select 1 from pw_audit_log where subject_id = $1`, [s.tagId])).toHaveLength(0);
    expect(await q(`select 1 from provenance_events where artwork_id = $1`, [s.artworkId])).toHaveLength(0);
    expect(await q(`select 1 from pending_safe_actions where subject_id = $1`, [s.tagId])).toHaveLength(0);
    const [exh] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [s.exhibitionId]);
    expect(exh.status).toBe("published");

    // The pages refuse them too.
    actAs(finance);
    await expect(NfcTagsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/redirect/i);
    await expect(NfcTagDetailPage({ params: Promise.resolve({ tagId: s.tagId }) })).rejects.toThrow(/redirect/i);
  });

  it("a Super Admin may revoke", async () => {
    const s = await seed();
    const sup = await makeUser("admin");
    await grantTestAdminRole(sup.id, "super_admin");
    actAs(sup);
    expect((await revokeTag({ tagId: s.tagId, reason: "Super Admin revoke" })).ok).toBe(true);
  });
});

describe("NFC manager pages", () => {
  it("finds a tag by artwork title, chip UID or artist, and shows its detail without key material", async () => {
    const s = await seed();
    await resolveTagScan(s.uid, await realSun(s.keyReference, s.uid, 1)); // one verified scan
    await resolveTagScan(s.uid); // one malformed
    await blockchainAdmin();

    for (const query of [s.title, s.uid.toUpperCase().match(/../g)!.join(":"), s.tagId]) {
      const html = renderToStaticMarkup(await NfcTagsPage({ searchParams: Promise.resolve({ q: query }) }));
      expect(html).toContain(s.tagId);
      expect(html).toContain(s.title);
    }
    const none = renderToStaticMarkup(await NfcTagsPage({ searchParams: Promise.resolve({ q: s.title, status: "revoked" }) }));
    expect(none).toContain("No tag matches that search.");

    const html = renderToStaticMarkup(await NfcTagDetailPage({ params: Promise.resolve({ tagId: s.tagId }) }));
    expect(html).toContain(s.title);
    expect(html).toContain("Key reference present");
    expect(html).not.toContain(s.keyReference);
    expect(html).toContain("verified");
    expect(html).toContain("malformed (no SUN data)");
    expect(html).toContain(nfcUidCommitment(s.uid, KEY)); // on-chain hash
    expect(html).toContain("Revoke tag");
    expect(html).toContain("Replace chip");
    // §A13: the owner's address is masked.
    const [u] = await q<{ email: string }>(`select email from "user" where id = $1`, [s.artist.id]);
    expect(html).not.toContain(u.email);
    expect(html).toContain(`${u.email[0]}***@`);
  });
});
