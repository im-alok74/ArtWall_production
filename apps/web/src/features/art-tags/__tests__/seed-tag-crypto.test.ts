import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Plain Node module shared by seed-demo.mjs and scripts/demo/up.mjs (no
// bundler there), so the test reaches out to it the way seed-guard.test does.
import {
  demoTagSecrets,
  nfcSunQuery,
  seedKeyReference,
  seedNfcUid,
  signArtTagQrToken,
  signSlotQrToken,
} from "../../../../scripts/seed-tag-crypto.mjs";
import { getKmsClient } from "@/lib/blockchain/kms";
import { normaliseNfcUid, verifySunMessage } from "@/lib/blockchain/ntag424";
import { verifyQrToken as verifyArtTagQrToken } from "@/lib/blockchain/qr-signing";
import { verifyQrToken as verifyPwQrToken } from "@/features/physical-wall/qr";

/**
 * The demo seeds NFC tags, a QR ArtTag and slot QR codes without going through
 * the app, so each seeded value is checked here with the app's own verifier.
 * Before this, the NFC UIDs were not hex and the QR codes were unsigned, so
 * every one of them failed these checks.
 */
const MASTER = "a1".repeat(16);
const SEED = "b2".repeat(32);
const SECRET = "demo-server-secret-for-the-test";

const saved = { ...process.env };
beforeEach(() => {
  process.env.NTAG424_MASTER_KEY_KMS_REF = MASTER;
  process.env.QR_SIGNING_ED25519_SEED = SEED;
  process.env.SERVER_SECRET = SECRET;
});
afterEach(() => {
  process.env = { ...saved };
});

describe("demoTagSecrets", () => {
  const counting = () => {
    let n = 0;
    return (size: number) => Buffer.alloc(size, ++n);
  };

  it("generates both keys in the format kms.ts and qr-signing.ts expect", () => {
    const keys = demoTagSecrets({}, counting());
    expect(keys.NTAG424_MASTER_KEY_KMS_REF).toMatch(/^[0-9a-f]{32}$/);
    expect(keys.QR_SIGNING_ED25519_SEED).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps well-formed values from the last run and replaces bad ones", () => {
    expect(demoTagSecrets({ NTAG424_MASTER_KEY_KMS_REF: MASTER, QR_SIGNING_ED25519_SEED: SEED })).toEqual({
      NTAG424_MASTER_KEY_KMS_REF: MASTER,
      QR_SIGNING_ED25519_SEED: SEED,
    });
    const fixed = demoTagSecrets({ NTAG424_MASTER_KEY_KMS_REF: "abc", QR_SIGNING_ED25519_SEED: "" }, counting());
    expect(fixed.NTAG424_MASTER_KEY_KMS_REF).toBe("01".repeat(16));
    expect(fixed.QR_SIGNING_ED25519_SEED).toBe("02".repeat(32));
  });

  it("is what demo:up writes to the demo env, for the seed too", () => {
    const up = readFileSync(resolve(__dirname, "../../../../../../scripts/demo/up.mjs"), "utf8");
    expect(up).toMatch(/NTAG424_MASTER_KEY_KMS_REF: tagSecrets\.NTAG424_MASTER_KEY_KMS_REF/);
    expect(up).toMatch(/QR_SIGNING_ED25519_SEED: tagSecrets\.QR_SIGNING_ED25519_SEED/);
    expect(up).toMatch(/NTAG424_MASTER_KEY_KMS_REF: env\.NTAG424_MASTER_KEY_KMS_REF/);
    expect(up).toMatch(/SERVER_SECRET: env\.SERVER_SECRET/);
  });
});

describe("seeded NFC tags", () => {
  it("have a 14-hex UID that createTag would store as is, and a key reference of its shape", () => {
    for (const key of ["path4", "path5"]) {
      const uid = seedNfcUid(key);
      expect(uid).toMatch(/^04[0-9a-f]{12}$/);
      expect(normaliseNfcUid(uid)).toBe(uid);
      expect(seedKeyReference(key)).toMatch(/^kmsref_[A-Za-z0-9_-]{16}$/);
    }
    expect(seedNfcUid("path4")).not.toBe(seedNfcUid("path5"));
    expect(seedNfcUid("path4")).toBe(seedNfcUid("path4"));
  });

  it("verify a scan link built from the demo master key, once per counter", async () => {
    const uidHex = seedNfcUid("path4");
    const keyReference = seedKeyReference("path4");
    const uid = Buffer.from(uidHex, "hex");
    const kms = getKmsClient();
    const metaReadKey = await kms.deriveTagKey(keyReference, uid, "meta");
    const macReadKey = await kms.deriveTagKey(keyReference, uid, "mac");

    const sun = nfcSunQuery({ masterKeyHex: MASTER, keyReference, uidHex, counter: 4 });
    const check = (lastSeenCounter: number) =>
      verifySunMessage({ metaReadKey, macReadKey, piccDataHex: sun.piccData, cmacHex: sun.cmac, lastSeenCounter });
    expect(check(3)).toEqual({ ok: true, uid: uidHex, readCounter: 4 });
    expect(check(4)).toEqual({ ok: false, reason: "replay" });

    // Built with another master key, the same tag's link does not verify.
    const forged = nfcSunQuery({ masterKeyHex: "c3".repeat(16), keyReference, uidHex, counter: 5 });
    expect(
      verifySunMessage({ metaReadKey, macReadKey, piccDataHex: forged.piccData, cmacHex: forged.cmac, lastSeenCounter: 3 }).ok,
    ).toBe(false);
  });

  it("refuses inputs the app would never verify", () => {
    expect(() => nfcSunQuery({ masterKeyHex: "short", keyReference: "r", uidHex: seedNfcUid("x"), counter: 1 })).toThrow();
    expect(() => nfcSunQuery({ masterKeyHex: MASTER, keyReference: "r", uidHex: "SEED-NFC-PATH4", counter: 1 })).toThrow();
  });
});

describe("seeded QR codes", () => {
  it("a QR ArtTag token verifies with qr-signing.ts and is stable across re-runs", () => {
    const token = signArtTagQrToken("seed_tag_path6", "seed_art_path6", SEED, 1767225600);
    expect(verifyArtTagQrToken(token)).toEqual({
      ok: true,
      payload: { tagId: "seed_tag_path6", artworkId: "seed_art_path6", issuedAt: 1767225600 },
    });
    expect(signArtTagQrToken("seed_tag_path6", "seed_art_path6", SEED, 1767225600)).toBe(token);
    expect(verifyArtTagQrToken("SEED-QR-PATH6").ok).toBe(false);
  });

  it("a slot token opens at /q (physical-wall/qr.ts) and keeps the seed_ prefix", () => {
    const token = signSlotQrToken("seed_qr_slot_a1", SECRET);
    expect(token.startsWith("seed_qr_slot_a1.")).toBe(true);
    expect(verifyPwQrToken(token)).toBe(true);
    // The old seed value, and one signed with another secret, do not.
    expect(verifyPwQrToken("seed_qr_slot_a1")).toBe(false);
    expect(verifyPwQrToken(signSlotQrToken("seed_qr_slot_a1", "another-secret"))).toBe(false);
  });
});
