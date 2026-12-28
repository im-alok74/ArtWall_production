import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { z } from "zod";

import { normaliseNfcUid } from "@/lib/blockchain/ntag424";

/**
 * Pure parts of the Blockchain Admin NFC manager: thresholds, input schemas,
 * owner masking and the Safe call for a chip replacement. No database here.
 */

/** A scan rejected before it could show anything. */
export type RejectedScanReason = "bad_signature" | "replay" | "malformed" | "revoked";

/** Rejections that point at a copied or probed chip, rather than a stale link. */
export const TAMPER_REASONS = ["bad_signature", "replay"] as const;
/** More than this many tamper rejections on one tag in the window raises an alert. */
export const TAMPER_THRESHOLD = 3;
export const TAMPER_WINDOW_MS = 24 * 60 * 60 * 1000;

export const isTampered = (recentTamperScans: number) => recentTamperScans > TAMPER_THRESHOLD;

export const BINDING_STATUSES = ["unprovisioned", "provisioned", "bound", "revoked"] as const;
export const TAGS_PER_PAGE = 25;

const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().trim().max(max).optional());

/** The search form on the NFC manager. Every field is optional. */
export const tagSearchSchema = z.object({
  q: optionalText(200),
  status: z.preprocess((v) => (v === "" ? undefined : v), z.enum(BINDING_STATUSES).optional()),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type TagSearch = z.infer<typeof tagSearchSchema>;

/**
 * The search box takes a tag id, a chip UID in any spelling
 * (04:A1:B2... or 04a1b2...), an artwork id or title, or an artist's name or
 * handle. The UID form is only tried when the text could be one.
 */
export function searchTerms(q: string | undefined): { text: string; uid: string | null } | null {
  if (!q) return null;
  const uid = normaliseNfcUid(q);
  return { text: q, uid: /^[0-9a-f]{8,20}$/.test(uid) ? uid : null };
}

/** Escape a LIKE pattern so a user's % or _ match themselves. */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Bible §A13: the admin console may know who owns a work, but nothing here
 * needs their contact details, so the address is shown masked: a***@example.com.
 */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email[0]}***${email.slice(at)}`;
}

/** Why a chip was replaced, as ArtworkRegistry records it (REPLACE_DAMAGED = 1 ... REPLACE_OTHER = 4). */
export const REPLACE_REASON_CODES = { damaged: 1, lost: 2, tampered: 3, other: 4 } as const;
export type ReplaceReasonCode = keyof typeof REPLACE_REASON_CODES;

const reasonText = z
  .string({ error: "Say why." })
  .trim()
  .min(5, "Say why, in a few words: this goes in the audit log.")
  .max(500, "Keep the reason under 500 characters.");

export const revokeTagSchema = z.object({
  tagId: z.string().trim().min(1).max(64),
  reason: reasonText,
});

export const replaceTagSchema = z
  .object({
    tagId: z.string().trim().min(1).max(64),
    newTagUid: z.string({ error: "Enter the new chip's UID." }).trim().min(4, "Enter the new chip's UID.").max(128),
    reasonCode: z.enum(["damaged", "lost", "tampered", "other"]),
    reason: reasonText,
  })
  .transform((v) => ({ ...v, newTagUid: normaliseNfcUid(v.newTagUid) }))
  .refine((v) => /^[0-9a-f]{14}$/.test(v.newTagUid), {
    error: "An NFC chip's UID is 7 bytes: 14 hex characters (e.g. 04:A1:B2:C3:D4:E5:F6).",
    path: ["newTagUid"],
  });

export const REPLACE_NFC_TAG_SIG = "replaceNfcTag(uint256,bytes32,uint8)";
const replaceAbi = parseAbi(["function replaceNfcTag(uint256 tokenId, bytes32 newHash, uint8 reason)"]);

/**
 * Bible rule 15: the transaction the Safe signs to move an artwork to a new
 * chip (replaceNfcTag is admin-only on chain). The old hash is retired there
 * for good, as the old tag row is here.
 */
export function replaceNfcTagCalldata(tokenId: string, newHash: Hex, reason: ReplaceReasonCode): Hex {
  if (!/^0x[0-9a-f]{64}$/i.test(newHash)) throw new Error("the new tag hash must be a bytes32");
  return encodeFunctionData({
    abi: replaceAbi,
    functionName: "replaceNfcTag",
    args: [BigInt(tokenId), newHash, REPLACE_REASON_CODES[reason]],
  });
}

/** What the tag list shows for a tag's state. A replaced chip reads as retired. */
export function tagStateLabel(t: { bindingStatus: string; replacedByTagId: string | null }): string {
  if (t.bindingStatus === "revoked") return t.replacedByTagId ? "retired (replaced)" : "revoked";
  return t.bindingStatus;
}
