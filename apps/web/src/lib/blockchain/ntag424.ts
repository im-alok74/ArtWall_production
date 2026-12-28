import "server-only";
import { createCipheriv, createDecipheriv, timingSafeEqual } from "node:crypto";

/**
 * BC-3.09: NTAG424 DNA SUN (Secure Unique NFC) message authentication.
 *
 * An NTAG424 DNA tag configured for SDM (Secure Dynamic Messaging) appends a
 * fresh `picc_data` (encrypted UID + read counter) and a CMAC to every NDEF
 * URL it serves, e.g.:
 *
 *   https://artwall.in/t/<tagId>?picc_data=<hex>&cmac=<hex>
 *
 * This module implements the two NXP-specified primitives needed to verify
 * that message server-side, from first principles (Node's built-in
 * `crypto` AES-ECB/CBC — no new dependency):
 *
 *   1. AES-128 CMAC (NIST SP 800-38B / RFC 4493) — the general-purpose MAC
 *      primitive every other function here is built from.
 *   2. SDM decrypt of `picc_data` (AES-128-CBC, zero IV) to recover the
 *      tag's 7-byte UID and its monotonic read counter.
 *   3. SUN MAC verification: a session key KSesSDMFileReadMAC is derived
 *      from SDMFileReadKey and SV2 (which carries the UID and read counter),
 *      then the MAC is taken over the SDM MAC input and truncated to 8 bytes.
 *
 * Reference: AN12196 "NTAG 424 DNA and NTAG 424 DNA TagTamper features and
 * hints", NXP Semiconductors, SDM / SUN MAC sections. The worked example in
 * that note (all-zero keys) is pinned in the unit tests. No NXP code is used.
 *
 * Tag configuration this module expects (set when the tag is personalised):
 *   - PICC data is encrypted (SDMMetaRead key set) with UID and SDMReadCtr
 *     mirroring both on, so the PICCDataTag byte is 0xC7.
 *   - SDMMACInputOffset == SDMMACOffset, so the MAC input is empty and the
 *     URL carries only picc_data and cmac. A tag personalised with a
 *     different MAC input offset will be rejected here as bad_cmac.
 */

const BLOCK_SIZE = 16;

function xorBlock(a: Uint8Array<ArrayBufferLike>, b: Uint8Array<ArrayBufferLike>): Uint8Array {
  const out = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** Left-shift a 16-byte block by 1 bit, returning the shifted block (carry discarded). */
function leftShift1(block: Uint8Array<ArrayBufferLike>): Uint8Array {
  const out = new Uint8Array(BLOCK_SIZE);
  let carry = 0;
  for (let i = BLOCK_SIZE - 1; i >= 0; i--) {
    const byte = block[i];
    out[i] = ((byte << 1) | carry) & 0xff;
    carry = (byte & 0x80) ? 1 : 0;
  }
  return out;
}

function aesEcbEncryptBlock(key: Buffer, block: Uint8Array<ArrayBufferLike>): Uint8Array {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return new Uint8Array(Buffer.concat([cipher.update(block), cipher.final()]));
}

const RB = 0x87; // AES block size 128 -> Rb constant per NIST SP 800-38B

/** Derive CMAC subkeys K1, K2 from `key` (NIST SP 800-38B section 6.1). */
function deriveSubkeys(key: Buffer): { k1: Uint8Array; k2: Uint8Array } {
  const zero = new Uint8Array(BLOCK_SIZE);
  const l = aesEcbEncryptBlock(key, zero);

  const k1 = leftShift1(l);
  if (l[0] & 0x80) k1[BLOCK_SIZE - 1] ^= RB;

  const k2 = leftShift1(k1);
  if (k1[0] & 0x80) k2[BLOCK_SIZE - 1] ^= RB;

  return { k1, k2 };
}

/**
 * AES-128 CMAC (NIST SP 800-38B). `key` must be 16 bytes. Returns the full
 * 16-byte MAC; callers that only need a truncated tag (SDM CMACs are
 * truncated to 8 bytes) slice the result themselves.
 */
export function aesCmac(key: Buffer, message: Uint8Array): Uint8Array {
  if (key.length !== 16) throw new Error("aesCmac: key must be 16 bytes");
  const { k1, k2 } = deriveSubkeys(key);

  const numBlocks = message.length === 0 ? 1 : Math.ceil(message.length / BLOCK_SIZE);
  const isComplete = message.length > 0 && message.length % BLOCK_SIZE === 0;

  let mBlock: Uint8Array;
  if (isComplete) {
    const lastStart = (numBlocks - 1) * BLOCK_SIZE;
    mBlock = xorBlock(message.slice(lastStart, lastStart + BLOCK_SIZE), k1);
  } else {
    const lastStart = (numBlocks - 1) * BLOCK_SIZE;
    const lastBlock = message.slice(lastStart);
    const padded = new Uint8Array(BLOCK_SIZE);
    padded.set(lastBlock);
    padded[lastBlock.length] = 0x80; // ISO/IEC 9797-1 padding method 2
    mBlock = xorBlock(padded, k2);
  }

  let x: Uint8Array<ArrayBufferLike> = new Uint8Array(BLOCK_SIZE); // CBC chaining value, starts at 0
  for (let i = 0; i < numBlocks - 1; i++) {
    const block = message.slice(i * BLOCK_SIZE, (i + 1) * BLOCK_SIZE);
    x = aesEcbEncryptBlock(key, xorBlock(x, block));
  }
  return aesEcbEncryptBlock(key, xorBlock(x, mBlock));
}

/** SV2 prefix for the SDM MAC session key (AN12196, SDM session key
 *  generation): 3C C3 00 01 00 80, followed by UID (7) || SDMReadCtr (3, LSB first). */
const SV2_PREFIX = [0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80] as const;

function counterToLe24(readCounter: number): Uint8Array {
  return new Uint8Array([readCounter & 0xff, (readCounter >> 8) & 0xff, (readCounter >> 16) & 0xff]);
}

/** KSesSDMFileReadMAC = CMAC(SDMFileReadKey, SV2). SV2 is exactly one
 *  16-byte block for a 7-byte UID, so no padding is involved. */
export function deriveSdmMacSessionKey(macReadKey: Buffer, uid: Uint8Array, readCounter: number): Buffer {
  if (uid.length !== 7) throw new Error("NTAG424 UID must be 7 bytes");
  const sv2 = new Uint8Array(SV2_PREFIX.length + uid.length + 3);
  sv2.set(SV2_PREFIX, 0);
  sv2.set(uid, SV2_PREFIX.length);
  sv2.set(counterToLe24(readCounter), SV2_PREFIX.length + uid.length);
  return Buffer.from(aesCmac(macReadKey, sv2));
}

/**
 * The 8-byte SUN MAC a tag appends as `cmac`: the full CMAC under
 * KSesSDMFileReadMAC over the SDM MAC input, truncated to its odd-indexed
 * bytes (1, 3, ..., 15), which AN12196 calls MACt. With our tag
 * configuration the MAC input is the empty string (see module header).
 */
export function computeSunMac(macReadKey: Buffer, uid: Uint8Array, readCounter: number): Uint8Array {
  const sessionKey = deriveSdmMacSessionKey(macReadKey, uid, readCounter);
  const fullMac = aesCmac(sessionKey, new Uint8Array(0));
  const truncated = new Uint8Array(8);
  for (let i = 0; i < 8; i++) truncated[i] = fullMac[2 * i + 1];
  return truncated;
}

// ponytail: no deriveSdmEncSessionKey — this module's picc_data decrypt uses
// SDMMetaReadKey directly (per AN12196, that field needs no session-key
// step); add the ENC session-key derivation only if a future SDM field
// (e.g. an encrypted file read) actually requires it.

const PICC_DATA_TAG_UID_AND_COUNTER = 0xc7;

export interface PiccData {
  uid: Uint8Array; // 7 bytes
  readCounter: number; // 24-bit little-endian monotonic counter
}

/**
 * Decrypt a tag's `picc_data` block (16 bytes: PICCDataTag + 7-byte UID +
 * 3-byte LE counter + 5 random bytes) using the metadata-read key
 * (SDMMetaReadKey), diversified per tag.
 */
export function decryptPiccData(metaReadKey: Buffer, piccDataCiphertext: Uint8Array): PiccData {
  if (piccDataCiphertext.length !== 16) {
    throw new Error("picc_data must be exactly 16 bytes");
  }
  // NTAG424 SDM encrypts picc_data with AES-CBC, IV = 0, keyed directly with
  // SDMMetaReadKey (no session-key step for this specific field, per AN12196).
  const decipher = createDecipheriv("aes-128-cbc", metaReadKey, Buffer.alloc(16));
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(piccDataCiphertext), decipher.final()]);

  // PICCDataTag 0xC7: bit 7 UID mirrored, bit 6 SDMReadCtr mirrored, low
  // nibble UID length 7. Anything else means the layout below does not hold
  // (or the wrong key was used), so refuse rather than read garbage.
  if (plain[0] !== PICC_DATA_TAG_UID_AND_COUNTER) {
    throw new Error("unexpected PICCDataTag");
  }
  const uid = new Uint8Array(plain.subarray(1, 8));
  const counterBytes = plain.subarray(8, 11);
  const readCounter = counterBytes[0] | (counterBytes[1] << 8) | (counterBytes[2] << 16);
  return { uid, readCounter };
}

/**
 * Verify the 8-byte SUN MAC from the URL against the one computed from
 * `macReadKey` (SDMFileReadKey, diversified per tag) and the UID and read
 * counter recovered from picc_data. Constant-time comparison.
 */
export function verifySdmCmac(
  macReadKey: Buffer,
  uid: Uint8Array,
  readCounter: number,
  receivedCmac: Uint8Array,
): boolean {
  if (receivedCmac.length !== 8 || uid.length !== 7) return false;
  const expected = computeSunMac(macReadKey, uid, readCounter);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(receivedCmac));
}

/**
 * Full SUN verification: decrypt picc_data to get (uid, counter), verify the
 * CMAC against it, and reject replay (counter must be strictly greater than
 * the last-seen value for this tag — the caller passes in the stored
 * high-water mark and persists the new one only after this returns ok).
 */
export type SunVerdict =
  | { ok: true; uid: string; readCounter: number }
  | { ok: false; reason: "bad_cmac" | "replay" | "malformed" };

export function verifySunMessage(params: {
  metaReadKey: Buffer;
  macReadKey: Buffer;
  piccDataHex: string;
  cmacHex: string;
  lastSeenCounter: number | null;
}): SunVerdict {
  const { metaReadKey, macReadKey, piccDataHex, cmacHex, lastSeenCounter } = params;

  let piccData: Uint8Array;
  let cmac: Uint8Array;
  try {
    piccData = hexToBytes(piccDataHex);
    cmac = hexToBytes(cmacHex);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (piccData.length !== 16 || cmac.length !== 8) return { ok: false, reason: "malformed" };

  let decrypted: PiccData;
  try {
    decrypted = decryptPiccData(metaReadKey, piccData);
  } catch {
    return { ok: false, reason: "malformed" };
  }

  const valid = verifySdmCmac(macReadKey, decrypted.uid, decrypted.readCounter, cmac);
  if (!valid) return { ok: false, reason: "bad_cmac" };

  // BC-3.09: reject replay — the counter must strictly increase. A scan
  // presenting a counter <= the last one this server recorded for this tag
  // is either a replayed/captured URL or a cloned tag, never a fresh scan.
  if (lastSeenCounter !== null && decrypted.readCounter <= lastSeenCounter) {
    return { ok: false, reason: "replay" };
  }

  return { ok: true, uid: bytesToHex(decrypted.uid), readCounter: decrypted.readCounter };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("invalid hex");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * BC-3.10: per-tag key diversification. Each physical tag gets its own
 * SDMMetaReadKey/SDMMacReadKey, derived from a single KMS-held master key
 * plus the tag's UID — never a shared key across tags, and the master key
 * itself never leaves the KMS boundary (see kms.ts: this function is only
 * ever called with a key already unwrapped by the KMS client, inside the
 * provisioning action, and the diversified key is written back to the HSM
 * for the tag — the app DB stores only `keyReference`, a KMS key id/alias,
 * never raw key bytes).
 */
export function diversifyTagKey(masterKey: Buffer, tagUid: Uint8Array, purpose: "meta" | "mac"): Buffer {
  const label = purpose === "meta" ? 0xa5 : 0x5a;
  const input = new Uint8Array(1 + tagUid.length);
  input[0] = label;
  input.set(tagUid, 1);
  return Buffer.from(aesCmac(masterKey, input));
}

/** An NTAG424 UID is 7 bytes. One spelling everywhere: 14 lowercase hex, no `:`, `-` or spaces. */
export function normaliseNfcUid(uid: string): string {
  return uid.replace(/[\s:-]/g, "").toLowerCase();
}
