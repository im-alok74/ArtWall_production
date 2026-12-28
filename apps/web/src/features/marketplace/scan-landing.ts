import { askingPriceLabel } from "@/features/marketplace/price-label";

/**
 * What a physical scan shows a buyer (Bible rule 37: physical scans should
 * create discovery and sales).
 *
 * Both scan landings, /tag/[uid] (an NFC tap or a tag QR) and
 * /physical-wall/a/[id] (the QR beside a piece on the wall), used to stop at
 * an image and a title. The only page with price, Buy now, offers and
 * provenance is /artwork/[id], and neither scan page linked to it. This is the
 * small panel that closes that gap: one primary link to the artwork page, the
 * price as that page prints it, and one line of provenance.
 *
 * Pure. The facts come from load-scan-landing.ts, which only builds them for
 * a work whose artwork page exists (public, published artist, not blocked).
 * A private work never gets a panel, so FE-2.11 holds: a tag bound to a
 * private work reads exactly like an unbound tag.
 */

export interface ScanLandingFacts {
  artworkId: string;
  pricePaise: number | null;
  /** The artwork page would show Buy now to a logged-out visitor. */
  forSale: boolean;
  /** Bound tags only (art_tags.binding_status = 'bound'). */
  tags: { id: string; tagType: string }[];
  /** From loadTrustDimensions: a minted commitment or a minted certificate. */
  blockchainAnchored: boolean;
  /** From loadTrustDimensions: a certificate issued or further along. */
  coaIssued: boolean;
}

export interface ScanLanding {
  href: string;
  cta: string;
  priceLabel: string | null;
  provenance: string;
}

export const SCAN_CTA_BUY = "View and buy";
export const SCAN_CTA_VIEW = "View this work";

function tagName(tagType: string): string {
  return tagType === "nfc" ? "NFC" : "QR";
}

/**
 * `scannedTagId` is the tag this visit was verified against, if any. It only
 * says "verified" for a tag that is actually bound to this work; any other
 * bound tag is reported as linked, never as verified.
 */
export function buildScanLanding(facts: ScanLandingFacts, scannedTagId: string | null = null): ScanLanding {
  const scanned = scannedTagId ? facts.tags.find((t) => t.id === scannedTagId) : undefined;
  const tagLine = scanned
    ? `${tagName(scanned.tagType)} tag verified`
    : facts.tags[0]
      ? `${tagName(facts.tags[0].tagType)} tag linked`
      : null;

  const chainLine = facts.blockchainAnchored
    ? "Recorded on-chain"
    : facts.coaIssued
      ? "Certificate issued, not yet on-chain"
      : "Not yet recorded on-chain";

  return {
    href: `/artwork/${facts.artworkId}`,
    // Sold, reserved or on exhibition: still worth the trip (inquire, offers,
    // provenance), but the button must not promise a purchase checkout refuses.
    cta: facts.forSale ? SCAN_CTA_BUY : SCAN_CTA_VIEW,
    priceLabel: askingPriceLabel(facts.pricePaise),
    provenance: [tagLine, chainLine].filter(Boolean).join(" · "),
  };
}
