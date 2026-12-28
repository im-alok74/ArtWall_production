import "server-only";

import { features } from "@/config/site";
import { loadDemandStatus } from "@/features/demand/aggregate";
import { getArtworkDetail } from "@/features/marketplace/actions";
import { purchasability } from "@/features/marketplace/purchasable";
import { buildScanLanding, type ScanLanding } from "@/features/marketplace/scan-landing";
import { loadTrustDimensions } from "@/features/policy/trust";

/**
 * The "View and buy" panel for a scan landing, or null when there is no
 * artwork page to send the scanner to.
 *
 * Gated on getArtworkDetail, the same read /artwork/[id] renders from, so the
 * link exists exactly when that page does: the work is public, its artist's
 * profile is published, and no staff block is live. Private, unpublished or
 * blocked work gets null, and the scan page shows no link and no hint.
 *
 * The Buy now rule is the artwork page's own (`purchasability` for a
 * logged-out visitor, with the demand-triggered sale boolean), so the panel
 * never says "buy" for a work the page would only let you inquire about.
 *
 * An extra on the scan page, not the page itself: a failed read hides the
 * panel and leaves the scan result as it was.
 */
export async function loadScanLanding(
  artworkId: string,
  scannedTagId: string | null = null
): Promise<ScanLanding | null> {
  try {
    const detail = await getArtworkDetail(artworkId);
    if (!detail) return null;

    const [trust, demand] = await Promise.all([loadTrustDimensions(detail.id), loadDemandStatus(detail.id)]);
    const forSale = purchasability(detail, null, features.marketplaceCheckout, demand.thresholdCrossed).buyable;

    return buildScanLanding(
      {
        artworkId: detail.id,
        pricePaise: detail.pricePaise,
        forSale,
        tags: detail.tags.map((t) => ({ id: t.id, tagType: t.tagType })),
        blockchainAnchored: trust.blockchainAnchored,
        coaIssued: trust.coaIssued,
      },
      scannedTagId
    );
  } catch (error) {
    console.error("[scan] could not load the artwork panel", error);
    return null;
  }
}
