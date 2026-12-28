import "server-only";

import { and, eq, isNotNull } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { artTags, coaCertificates, mintCommitments } from "@/lib/db/schema";
import type { ProvenanceLevel, BindingLevel } from "@/features/policy/engine";
import { isCertifiedStatus } from "@/features/policy/trust";

/**
 * BC-3.08: compute the real blockchain provenance level (P0-P4) for one
 * artwork from actual on-chain/off-chain state, read live (same
 * never-mirror-a-column reasoning as trust.ts's loadTrustDimensions):
 *
 *   P4 minted              coa_certificates.status = 'minted'
 *                          (ArtwallCOA.mintWithVoucher confirmed on-chain —
 *                          BC-1.18/1.19's verifyMintTx, chain.ts)
 *   P3 anchored            a mint_commitments row for this artwork has
 *                          status = 'minted' (its merkle root is confirmed
 *                          on-chain via ArtwallCOA.commitRoot — gateway.ts's
 *                          recordOnChainProvenance), even if no 1:1 NFT was
 *                          separately minted for it
 *   P2 commitment_pending  a mint_commitments row exists but isn't 'minted'
 *                          yet (status 'pending' or 'failed' — a commitment
 *                          was created but is not confirmed on any chain)
 *   P1 coa_issued          a certificate counts as issued (trust.ts's
 *                          isCertifiedStatus: issued, metadata_pinned, minting,
 *                          failed; never draft or revoked), nothing on-chain yet
 *   P0 none                nothing above is true
 */
export async function computeProvenanceLevel(artworkId: string): Promise<ProvenanceLevel> {
  const [coaRows, commitmentRows] = await Promise.all([
    db.select({ status: coaCertificates.status }).from(coaCertificates).where(eq(coaCertificates.artworkId, artworkId)),
    db
      .select({ status: mintCommitments.status })
      .from(mintCommitments)
      .where(eq(mintCommitments.artworkId, artworkId)),
  ]);

  if (coaRows.some((r) => r.status === "minted")) return "P4";
  if (commitmentRows.some((r) => r.status === "minted")) return "P3";
  if (commitmentRows.length > 0) return "P2";
  if (coaRows.some((r) => isCertifiedStatus(r.status))) return "P1";
  return "P0";
}

/**
 * BC-3.12: the physical binding level (Bible §11: B0 none, B1 ArtQR, B2 ArtTag
 * NTAG424 DNA TT, B3 ArtFrame) for one artwork:
 *
 *   B2 bound     a tag is bound to this artwork (art_tags.boundAt is set)
 *   B0 unbound   no tag is bound to it
 *
 * B3 is the ArtFrame hardware tier. No ArtFrame tags exist yet, so nothing
 * reaches it; a verified scan proves a tag is live, it does not make it a
 * frame, so scans no longer lift a tag to B3 (they did before 0138).
 *
 * QR and NFC are not told apart here yet: canExhibit's gate is B2, and
 * putting a QR-only work at B1 would change who may exhibit, which is a
 * policy call of its own. art_tags.binding_level (0138) does tell them apart.
 */
export async function computeBindingLevel(artworkId: string): Promise<BindingLevel> {
  const [boundTag] = await db
    .select({ id: artTags.id })
    .from(artTags)
    .where(and(eq(artTags.artworkId, artworkId), isNotNull(artTags.boundAt)))
    .limit(1);

  return boundTag ? "B2" : "B0";
}
