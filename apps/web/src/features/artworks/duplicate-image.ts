/**
 * Bible §112, anti-fraud layer 1: perceptual-hash duplicate detection,
 * blocking at listing.
 *
 * A pHash is a 64-bit fingerprint of what an image looks like, not of its
 * bytes: a resized, recompressed or lightly edited copy of a photo keeps
 * almost the same bits. Two images are near-duplicates when their hashes
 * differ in only a few bits (the Hamming distance).
 *
 * Pure. The hash comes from Cloudinary (lib/cloudinary.ts, fetchImagePhash);
 * the comparison against other works runs in SQL with the same definition
 * (bit_count of the XOR), and the threshold is shared from here.
 */

/** Cloudinary returns the hash as 16 hex digits. */
const PHASH = /^[0-9a-f]{16}$/;

/**
 * At most this many differing bits (of 64) counts as the same image. 6 is
 * tight enough that two different paintings almost never collide, and loose
 * enough to catch a re-saved or slightly cropped copy.
 */
export const DEFAULT_PHASH_MAX_DISTANCE = 6;

/** PHASH_DUPLICATE_MAX_DISTANCE, when it is a whole number from 0 to 32; otherwise the default. */
export function phashMaxDistance(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PHASH_DUPLICATE_MAX_DISTANCE?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_PHASH_MAX_DISTANCE;
  const n = Number(raw);
  return n <= 32 ? n : DEFAULT_PHASH_MAX_DISTANCE;
}

/** A hash as stored (16 lowercase hex digits), or null when the value is not one. */
export function normalisePhash(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase().replace(/^0x/, "");
  return PHASH.test(value) ? value : null;
}

/** Number of differing bits between two 64-bit hashes. */
export function hammingDistance(a: string, b: string): number {
  const x = normalisePhash(a);
  const y = normalisePhash(b);
  if (!x || !y) throw new RangeError("Both hashes must be 16 hex digits");
  let diff = BigInt(`0x${x}`) ^ BigInt(`0x${y}`);
  let bits = 0;
  while (diff > 0n) {
    bits += Number(diff & 1n);
    diff >>= 1n;
  }
  return bits;
}

export function isNearDuplicate(a: string, b: string, maxDistance = DEFAULT_PHASH_MAX_DISTANCE): boolean {
  return hammingDistance(a, b) <= maxDistance;
}
