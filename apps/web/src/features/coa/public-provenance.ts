import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";

import { getProvenanceTimeline } from "@/features/coa/actions";
import {
  isTokenId,
  maskProvenanceEvent,
  PRIVATE_COLLECTION,
  publicCertificateStatus,
  monthYearLabel,
  type MaskedProvenanceEvent,
} from "@/features/coa/provenance-mask";
import { getCertificateForVerify } from "@/lib/catalog-cache";
import { db } from "@/lib/db/index";
import { coaCertificates } from "@/lib/db/schema";

export interface PublicProvenance {
  tokenId: string;
  artworkTitle: string;
  artworkImage: string | null;
  medium: string | null;
  year: number | null;
  artistName: string;
  certificateStatus: string;
  revoked: boolean;
  /** Always "Private Collection" on this page (§A13). */
  currentOwner: string;
  mintedWhen: string | null;
  /** The certificate's own page, for the full record. */
  verifyPath: string;
  events: MaskedProvenanceEvent[];
}

/**
 * Public provenance for a minted certificate token (§A13 masked). Reuses the
 * /verify loaders: the certificate from getCertificateForVerify (cached) and
 * the timeline from getProvenanceTimeline, which already drops tx hashes.
 * This only picks the public fields and masks them.
 *
 * Only tokens that were actually minted resolve (minted, or revoked after
 * minting). The token id is unique per chain and contract (0029); if two
 * contracts ever share one, the newest mint wins.
 */
export async function getPublicProvenance(tokenId: string): Promise<PublicProvenance | null> {
  if (!isTokenId(tokenId)) return null;
  const [row] = await db
    .select({ id: coaCertificates.id, mintedAt: coaCertificates.mintedAt })
    .from(coaCertificates)
    .where(and(eq(coaCertificates.tokenId, tokenId), inArray(coaCertificates.status, ["minted", "revoked"])))
    .orderBy(desc(coaCertificates.mintedAt))
    .limit(1);
  if (!row?.mintedAt) return null;

  const cert = await getCertificateForVerify(row.id);
  if (!cert) return null;
  const timeline = await getProvenanceTimeline(cert.artworkId);

  return {
    tokenId,
    artworkTitle: cert.artworkTitle,
    artworkImage: cert.artworkImage,
    medium: cert.medium,
    year: cert.year,
    artistName: cert.artistName,
    certificateStatus: publicCertificateStatus(cert.status),
    revoked: cert.status === "revoked",
    currentOwner: PRIVATE_COLLECTION,
    mintedWhen: monthYearLabel(row.mintedAt),
    verifyPath: `/verify/${cert.id}`,
    // Newest first, as getProvenanceTimeline returns it.
    events: timeline.map(maskProvenanceEvent),
  };
}
