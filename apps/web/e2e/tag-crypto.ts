import { createCipheriv, createHash, createPrivateKey, sign } from "node:crypto";

/**
 * Test-side copies of what a real tag carries, so an e2e scan goes through the
 * server's real verification (resolveTagScan) and not a stub.
 *
 * The app's own modules (src/lib/blockchain/ntag424.ts, kms.ts,
 * qr-signing.ts) import "server-only" and cannot load in the Playwright
 * process, so the few lines that build a tag's payload are mirrored here. They
 * must stay byte-for-byte compatible with those modules; if a scan spec starts
 * failing with "Signature could not be verified", compare against them first.
 *
 * Needs the same NTAG424_MASTER_KEY_KMS_REF and QR_SIGNING_ED25519_SEED the
 * app under test runs with.
 */

const BLOCK = 16;
const RB = 0x87;

function aesBlock(key: Buffer, block: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function shift1(block: Buffer): Buffer {
  const out = Buffer.alloc(BLOCK);
  let carry = 0;
  for (let i = BLOCK - 1; i >= 0; i--) {
    out[i] = ((block[i] << 1) | carry) & 0xff;
    carry = block[i] & 0x80 ? 1 : 0;
  }
  return out;
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(BLOCK);
  for (let i = 0; i < BLOCK; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** AES-128 CMAC (NIST SP 800-38B), as in ntag424.ts. */
function aesCmac(key: Buffer, message: Buffer): Buffer {
  const l = aesBlock(key, Buffer.alloc(BLOCK));
  const k1 = shift1(l);
  if (l[0] & 0x80) k1[BLOCK - 1] ^= RB;
  const k2 = shift1(k1);
  if (k1[0] & 0x80) k2[BLOCK - 1] ^= RB;

  const blocks = message.length === 0 ? 1 : Math.ceil(message.length / BLOCK);
  const complete = message.length > 0 && message.length % BLOCK === 0;
  const lastStart = (blocks - 1) * BLOCK;
  let last: Buffer;
  if (complete) {
    last = xor(message.subarray(lastStart, lastStart + BLOCK), k1);
  } else {
    const padded = Buffer.alloc(BLOCK);
    const tail = message.subarray(lastStart);
    tail.copy(padded);
    padded[tail.length] = 0x80;
    last = xor(padded, k2);
  }
  let x: Buffer = Buffer.alloc(BLOCK);
  for (let i = 0; i < blocks - 1; i++) x = aesBlock(key, xor(x, message.subarray(i * BLOCK, (i + 1) * BLOCK)));
  return aesBlock(key, xor(x, last));
}

function masterKey(): Buffer {
  const key = Buffer.from(process.env.NTAG424_MASTER_KEY_KMS_REF ?? "", "hex");
  if (key.length !== 16) throw new Error("NTAG424_MASTER_KEY_KMS_REF must be 16 bytes of hex");
  return key;
}

/** kms.ts EnvMasterKeyKms.deriveTagKey + ntag424.ts diversifyTagKey. */
function tagKey(keyReference: string, uid: Buffer, purpose: "meta" | "mac"): Buffer {
  const refTag = createHash("sha256").update(keyReference).digest().subarray(0, 4);
  const salted = Buffer.concat([uid, refTag]);
  return aesCmac(masterKey(), Buffer.concat([Buffer.from([purpose === "meta" ? 0xa5 : 0x5a]), salted]));
}

/** The picc_data and cmac an NTAG424 DNA tag appends to its URL at `counter`. */
export function sunMessage(keyReference: string, uidHex: string, counter: number) {
  const uid = Buffer.from(uidHex, "hex");
  const counterBytes = Buffer.from([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);

  const plain = Buffer.alloc(16);
  plain[0] = 0xc7;
  uid.copy(plain, 1);
  counterBytes.copy(plain, 8);
  const cipher = createCipheriv("aes-128-cbc", tagKey(keyReference, uid, "meta"), Buffer.alloc(16));
  cipher.setAutoPadding(false);
  const piccData = Buffer.concat([cipher.update(plain), cipher.final()]).toString("hex");

  const sv = Buffer.concat([Buffer.from([0x3c, 0xc3, 0x00, 0x01]), uid, counterBytes]);
  const session = aesCmac(tagKey(keyReference, uid, "mac"), sv);
  const full = aesCmac(session, Buffer.concat([uid, counterBytes]));
  const cmac = Buffer.from(Array.from({ length: 8 }, (_, i) => full[2 * i + 1])).toString("hex");
  return { piccData, cmac };
}

/** qr-signing.ts signQrToken: the payload printed into a QR art tag. */
export function qrToken(tagId: string, artworkId: string): string {
  const seed = Buffer.from(process.env.QR_SIGNING_ED25519_SEED ?? "", "hex");
  if (seed.length !== 32) throw new Error("QR_SIGNING_ED25519_SEED must be 32 bytes of hex");
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  const encoded = Buffer.from(JSON.stringify([1, tagId, artworkId, Math.floor(Date.now() / 1000)]));
  return `${encoded.toString("base64url")}.${sign(null, encoded, key).toString("base64url")}`;
}

export const tagCryptoConfigured = () =>
  Boolean(process.env.NTAG424_MASTER_KEY_KMS_REF && process.env.QR_SIGNING_ED25519_SEED);
