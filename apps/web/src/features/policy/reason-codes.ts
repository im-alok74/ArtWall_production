import type { ReasonCode } from "@/features/policy/engine";

/**
 * Human-readable copy for each PolicyEngine reason code (FE-3.11).
 *
 * The PolicyEngine only ever returns the codes in `ReasonCode` — this map is
 * exhaustive over that union so adding a new code without updating this file
 * is a type error, not a silent blank message.
 */
export const REASON_COPY: Record<ReasonCode, string> = {
  IDENTITY_NOT_VERIFIED: "The artist's identity is not verified yet.",
  PHYSICAL_BINDING_NOT_VERIFIED:
    "The physical work is not bound to a verified tag yet.",
  BLOCKCHAIN_NOT_ANCHORED: "Blockchain provenance has not been anchored yet.",
  COA_NOT_ISSUED: "No Certificate of Authenticity has been issued yet.",
  CURATION_NOT_APPROVED: "This artwork has not been approved by curation yet.",
  ARTWORK_NOT_PUBLISHED: "This artwork is not published yet.",
  ALREADY_LISTED: "This artwork is already listed.",
  ALREADY_MINTED: "This artwork has already been minted.",
  ARTWORK_BLOCKED: "This artwork has been blocked by our content team.",
  NOT_AVAILABLE: "This artwork is sold or reserved.",
  NO_PRICE: "This artwork is price on request.",
  NOT_OWNER: "Only the owner of this artwork can do this.",
  OWN_ARTWORK: "You already own this artwork.",
  OPEN_ORDER: "An order for this artwork is still in progress.",
  BINDING_SCAN_NOT_VERIFIED: "The tag on the work has not been scanned and verified at the wall.",
  CHAIN_NOT_VERIFIED: "The artwork's on-chain record has not been checked yet.",
  ARTWORK_MISMATCH: "The work on the wall is not the one this exhibition names.",
  SLOT_MISMATCH: "The work is not on the slot this exhibition was scheduled for.",
  INSTALLATION_EVIDENCE_MISSING: "Installation photos or the checklist are missing.",
  SLOT_NOT_ELIGIBLE: "This wall slot cannot take an exhibition.",
};

/**
 * The step that clears each reason, where there is one the artist can take.
 * Kept beside REASON_COPY so a reason and its fix are written once and read
 * the same in the booking flow, on the artwork page and at the wall counter.
 * Codes with no self-service fix (a staff block, a slot mismatch) have none.
 */
export const REASON_FIX: Partial<Record<ReasonCode, string>> = {
  IDENTITY_NOT_VERIFIED: "Verify the artist's identity in Studio > Settings.",
  PHYSICAL_BINDING_NOT_VERIFIED: "Bind a tag to the work in Studio > Tags.",
  BLOCKCHAIN_NOT_ANCHORED: "Anchor its certificate in Studio > Certificates.",
  COA_NOT_ISSUED: "Issue a certificate in Studio > Certificates.",
  ARTWORK_BLOCKED: "Contact the ArtWall team if you think this is a mistake.",
  NOT_AVAILABLE: "A sold work belongs to its buyer, so choose another piece or decide later.",
  NO_PRICE: "Set a price on the artwork first.",
  BINDING_SCAN_NOT_VERIFIED: "Scan the tag on the work at the wall.",
  INSTALLATION_EVIDENCE_MISSING: "Add the installation photos and finish the checklist.",
};

/**
 * Plain sentences for a list of reason codes: what is wrong, then how to fix
 * it. This is the only text a person should ever see for a refusal; the codes
 * themselves stay in logs and the policy decision table.
 */
export function explainReasons(reasons: readonly ReasonCode[]): string {
  return [...new Set(reasons)]
    .map((code) => [REASON_COPY[code], REASON_FIX[code]].filter(Boolean).join(" "))
    .join(" ");
}
