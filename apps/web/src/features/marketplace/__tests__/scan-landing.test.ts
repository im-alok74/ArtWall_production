import { describe, expect, it } from "vitest";

import { askingPriceLabel } from "@/features/marketplace/price-label";
import { buildScanLanding, SCAN_CTA_BUY, SCAN_CTA_VIEW, type ScanLandingFacts } from "@/features/marketplace/scan-landing";
import { formatINR } from "@/features/physical-wall/money";

const base: ScanLandingFacts = {
  artworkId: "art_1",
  pricePaise: 250_000,
  forSale: true,
  tags: [],
  blockchainAnchored: false,
  coaIssued: false,
};

describe("askingPriceLabel (the artwork page's price rule)", () => {
  it("prints the price as the artwork page does, and nothing for an unpriced work", () => {
    expect(askingPriceLabel(250_000)).toBe(formatINR(250_000));
    expect(askingPriceLabel(12_345)).toBe(formatINR(12_345));
    expect(askingPriceLabel(null)).toBeNull();
    expect(askingPriceLabel(undefined)).toBeNull();
  });
});

describe("buildScanLanding (Bible rule 37)", () => {
  it("sends a buyer to the artwork page with the price and a buy call to action", () => {
    const landing = buildScanLanding(base);
    expect(landing.href).toBe("/artwork/art_1");
    expect(landing.cta).toBe(SCAN_CTA_BUY);
    expect(landing.priceLabel).toBe(askingPriceLabel(250_000));
  });

  it("does not promise a purchase the artwork page would refuse", () => {
    const landing = buildScanLanding({ ...base, forSale: false });
    expect(landing.href).toBe("/artwork/art_1");
    expect(landing.cta).toBe(SCAN_CTA_VIEW);
  });

  it("shows no price line for an unpriced work", () => {
    expect(buildScanLanding({ ...base, pricePaise: null }).priceLabel).toBeNull();
  });

  it("says verified only for the tag this scan was verified against", () => {
    const tags = [
      { id: "tag_nfc", tagType: "nfc" },
      { id: "tag_qr", tagType: "qr" },
    ];
    expect(buildScanLanding({ ...base, tags }, "tag_qr").provenance).toMatch(/^QR tag verified/);
    expect(buildScanLanding({ ...base, tags }, "tag_nfc").provenance).toMatch(/^NFC tag verified/);
    // A wall QR scan (no art tag in hand) or a tag that is not this work's.
    expect(buildScanLanding({ ...base, tags }).provenance).toMatch(/^NFC tag linked/);
    expect(buildScanLanding({ ...base, tags }, "someone_elses_tag").provenance).toMatch(/^NFC tag linked/);
    expect(buildScanLanding(base, "tag_qr").provenance).not.toMatch(/tag/);
  });

  it("reports the on-chain state from the trust dimensions", () => {
    expect(buildScanLanding({ ...base, blockchainAnchored: true, coaIssued: true }).provenance).toBe("Recorded on-chain");
    expect(buildScanLanding({ ...base, coaIssued: true }).provenance).toBe("Certificate issued, not yet on-chain");
    expect(buildScanLanding(base).provenance).toBe("Not yet recorded on-chain");
    expect(
      buildScanLanding({ ...base, tags: [{ id: "t", tagType: "nfc" }], blockchainAnchored: true }, "t").provenance
    ).toBe("NFC tag verified · Recorded on-chain");
  });
});
