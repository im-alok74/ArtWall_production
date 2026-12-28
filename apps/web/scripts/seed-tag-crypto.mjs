/**
 * Tag and QR crypto for the seed scripts and the laptop demo.
 *
 * Plain Node, no dependencies and no path aliases, because it is loaded by
 * `node scripts/...` runs (seed-demo.mjs, scripts/demo/up.mjs) that have no
 * bundler. Every function here mirrors one in the app, byte for byte, so a
 * seeded row passes the same verification a row made in the app does:
 *
 *   signSlotQrToken      src/features/physical-wall/qr.ts       (what /q verifies)
 *   signArtTagQrToken    src/lib/blockchain/qr-signing.ts       (what /tag verifies for a QR tag)
 *   seedNfcUid + seedKeyReference
 *                        the shapes createTag stores for an NFC tag
 *                        (src/features/art-tags/actions.ts)
 *   nfcSunQuery          the picc_data/cmac a real NTAG424 chip appends, built
 *                        with the keys src/lib/blockchain/kms.ts derives
 *
 * The test (src/features/art-tags/__tests__/seed-tag-crypto.test.ts) checks
 * each one against the app's own verifier, so the two cannot drift apart.
 */
import { createCipheriv, createHash, createHmac, createPrivateKey, randomBytes, sign as edSign } from "node:crypto";

/** 16 bytes, hex: the AES-128 master key kms.ts reads from NTAG424_MASTER_KEY_KMS_REF. */
export const NTAG424_KEY_PATTERN = /^[0-9a-fA-F]{32}$/;
/** 32 bytes, hex: the Ed25519 seed qr-signing.ts reads from QR_SIGNING_ED25519_SEED. */
export const QR_SEED_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * The two tag secrets for the demo env file. A value already in the file is
 * kept when it is well formed, so re-running `pnpm demo:up` does not break the
 * tags and QR codes it seeded last time; anything missing or malformed is
 * generated fresh. `random` is injectable for the test.
 *
 * @param {Record<string, string | undefined>} [previous]
 * @param {(size: number) => Buffer} [random]
 * @returns {{ NTAG424_MASTER_KEY_KMS_REF: string, QR_SIGNING_ED25519_SEED: string }}
 */
export function demoTagSecrets(previous = {}, random = randomBytes) {
  const keepIf = (value, pattern) => (typeof value === "string" && pattern.test(value) ? value : undefined);
  return {
    NTAG424_MASTER_KEY_KMS_REF:
      keepIf(previous.NTAG424_MASTER_KEY_KMS_REF, NTAG424_KEY_PATTERN) ?? random(16).toString("hex"),
    QR_SIGNING_ED25519_SEED: keepIf(previous.QR_SIGNING_ED25519_SEED, QR_SEED_PATTERN) ?? random(32).toString("hex"),
  };
}

/**
 * A stable 7-byte NFC UID for a seeded tag: 14 lowercase hex, the one spelling
 * createTag accepts and stores (normaliseNfcUid). It starts with 04, NXP's
 * manufacturer byte, like a real NTAG424 chip.
 *
 * @param {string} key
 * @returns {string}
 */
export function seedNfcUid(key) {
  return "04" + createHash("sha256").update(`artwall-seed-nfc:${key}`).digest("hex").slice(0, 12);
}

/**
 * A key reference in the shape createTag gets from provisionKeyReference
 * (`kmsref_` + 12 bytes base64url). Stable per seeded tag, and like the real
 * one it carries no key material.
 *
 * @param {string} key
 * @returns {string}
 */
export function seedKeyReference(key) {
  return "kmsref_" + createHash("sha256").update(`artwall-seed-kmsref:${key}`).digest().subarray(0, 12).toString("base64url");
}

/**
 * A slot (or any pw_qr_tokens) token that /q accepts: `<id>.<96-bit HMAC>`,
 * keyed exactly as physical-wall/qr.ts keys it. `id` is the caller's, so the
 * seed can keep its `seed_` prefix (the purge matches on it).
 *
 * @param {string} id
 * @param {string} serverSecret
 * @returns {string}
 */
export function signSlotQrToken(id, serverSecret) {
  if (!serverSecret) throw new Error("signSlotQrToken needs SERVER_SECRET");
  if (!id || id.includes(".")) throw new Error("a QR token id must be non-empty and contain no '.'");
  const key = createHash("sha256").update(`${serverSecret}:physical-wall:qr:v1`).digest();
  const signature = createHmac("sha256", key).update(id).digest().subarray(0, 12).toString("base64url");
  return `${id}.${signature}`;
}

/**
 * The signed token a QR-type art tag stores as its tag_uid, as createTag mints
 * it with signQrToken. `issuedAt` is passed in so a re-run of the seed gives
 * the same token (Ed25519 signatures are deterministic).
 *
 * @param {string} tagId
 * @param {string} artworkId
 * @param {string} seedHex
 * @param {number} issuedAt unix seconds
 * @returns {string}
 */
export function signArtTagQrToken(tagId, artworkId, seedHex, issuedAt) {
  if (!seedHex || !QR_SEED_PATTERN.test(seedHex)) throw new Error("QR_SIGNING_ED25519_SEED must be 32 bytes of hex");
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privateKey = createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, Buffer.from(seedHex, "hex")]),
    format: "der",
    type: "pkcs8",
  });
  const encoded = Buffer.from(JSON.stringify([1, tagId, artworkId, issuedAt]));
  return `${encoded.toString("base64url")}.${edSign(null, encoded, privateKey).toString("base64url")}`;
}

// ── NTAG424 SUN message (what the chip appends to its URL) ────────────────────

function aesEcb(key, block) {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function shiftLeft(block) {
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) out[i] = ((block[i] << 1) | (i < 15 ? block[i + 1] >> 7 : 0)) & 0xff;
  return out;
}

/** AES-128 CMAC (NIST SP 800-38B), the same primitive ntag424.ts implements. */
function aesCmac(key, message) {
  const l = aesEcb(key, Buffer.alloc(16));
  const k1 = shiftLeft(l);
  if (l[0] & 0x80) k1[15] ^= 0x87;
  const k2 = shiftLeft(k1);
  if (k1[0] & 0x80) k2[15] ^= 0x87;

  const blocks = message.length === 0 ? 1 : Math.ceil(message.length / 16);
  const complete = message.length > 0 && message.length % 16 === 0;
  const last = Buffer.alloc(16);
  message.copy(last, 0, (blocks - 1) * 16);
  if (!complete) last[message.length - (blocks - 1) * 16] = 0x80;
  const subkey = complete ? k1 : k2;
  for (let i = 0; i < 16; i++) last[i] ^= subkey[i];

  let x = Buffer.alloc(16);
  for (let b = 0; b < blocks - 1; b++) {
    const block = message.subarray(b * 16, b * 16 + 16);
    for (let i = 0; i < 16; i++) x[i] ^= block[i];
    x = aesEcb(key, x);
  }
  for (let i = 0; i < 16; i++) x[i] ^= last[i];
  return aesEcb(key, x);
}

/** kms.ts EnvMasterKeyKms.deriveTagKey: the reference salts the UID, then ntag424.ts diversifies. */
function deriveTagKey(masterKeyHex, keyReference, uid, purpose) {
  const refTag = createHash("sha256").update(keyReference).digest().subarray(0, 4);
  const salted = Buffer.concat([uid, refTag]);
  return aesCmac(Buffer.from(masterKeyHex, "hex"), Buffer.concat([Buffer.from([purpose === "meta" ? 0xa5 : 0x5a]), salted]));
}

/**
 * The `picc_data` and `cmac` query values a genuine NTAG424 scan of this tag
 * would carry at read counter `counter`, built with the keys the app derives
 * from the master key and the tag's key reference. Lets a laptop demo show a
 * verified NFC scan with no chip. Each counter value verifies once: the app
 * refuses a counter it has already seen (replay).
 *
 * @param {{ masterKeyHex: string, keyReference: string, uidHex: string, counter: number }} tag
 * @returns {{ piccData: string, cmac: string }}
 */
export function nfcSunQuery({ masterKeyHex, keyReference, uidHex, counter }) {
  if (!NTAG424_KEY_PATTERN.test(masterKeyHex ?? "")) throw new Error("the NTAG424 master key must be 16 bytes of hex");
  if (!/^[0-9a-f]{14}$/.test(uidHex)) throw new Error("an NFC UID is 14 lowercase hex characters");
  if (!Number.isInteger(counter) || counter < 0 || counter > 0xffffff) throw new Error("the read counter is 24 bits");
  const uid = Buffer.from(uidHex, "hex");
  const counterLe = Buffer.from([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);

  // picc_data: tag byte, UID, LE24 counter, padding; AES-128-CBC with a zero IV
  // (one block, so plain ECB) under the meta read key.
  const plain = Buffer.concat([Buffer.from([0xc7]), uid, counterLe, Buffer.alloc(5)]);
  const piccData = aesEcb(deriveTagKey(masterKeyHex, keyReference, uid, "meta"), plain);

  // cmac: session key from the mac read key, CMAC over UID || counter, odd bytes kept.
  const macKey = deriveTagKey(masterKeyHex, keyReference, uid, "mac");
  const sessionKey = aesCmac(macKey, Buffer.concat([Buffer.from([0x3c, 0xc3, 0x00, 0x01]), uid, counterLe]));
  const full = aesCmac(sessionKey, Buffer.concat([uid, counterLe]));
  const cmac = Buffer.from([1, 3, 5, 7, 9, 11, 13, 15].map((i) => full[i]));

  return { piccData: piccData.toString("hex"), cmac: cmac.toString("hex") };
}
