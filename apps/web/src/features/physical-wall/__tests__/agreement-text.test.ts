import { describe, expect, it } from "vitest";

import {
  agreementClauses,
  agreementText,
  previewClauses,
  type AgreementFacts,
  type SaleTerms,
} from "@/features/physical-wall/agreement";

/**
 * Reported in the 2026-12-28 journey test: the agreement promised 15%
 * commission and a 4% + 1% resale split while the artwork page showed the
 * policy's platform share, and the Bible keeps those rates in versioned policy
 * rows (§A15, §91) with royalties set per work (§A2). The agreement must say
 * whatever it is given, so these use deliberately odd figures: a constant in
 * the text could not match them by accident.
 */

const sale = (overrides: Partial<SaleTerms> = {}): SaleTerms => ({
  policyVersion: 7,
  platformBps: 1250,
  curatorShareBps: 350,
  defaultRoyaltyBps: 650,
  works: [],
  ...overrides,
});

const facts = (overrides: Partial<AgreementFacts> = {}): AgreementFacts => ({
  bookingId: "bk_test",
  artistName: "Meera Rao",
  venueName: "Ric Platter, Jaipur",
  slotLabels: ["A1"],
  startDate: "2027-01-10",
  endDate: "2027-01-16",
  durationDays: 7,
  totalPaise: 11800,
  gstRatePct: 18,
  refundPercentage: 50,
  refundPolicyVersion: 2,
  gstin: "08ABFCA1595D1ZR",
  sale: sale(),
  ...overrides,
});

function saleBody(input: AgreementFacts) {
  const clause = agreementClauses(input).find((c) => c.heading === "4. If it sells");
  if (!clause) throw new Error("no sale clause");
  return clause.body;
}

describe("exhibition agreement sale clause", () => {
  it("states the platform share and policy version it is given", () => {
    const body = saleBody(facts());
    expect(body).toContain("12.5% of the sale price");
    expect(body).toContain("commission policy version 7");
    expect(body).toContain("a further 3.5% goes to them");
  });

  it("changes when the policy changes, so no rate is a constant", () => {
    const a = agreementText(facts({ sale: sale({ platformBps: 1000, policyVersion: 3 }) }));
    const b = agreementText(facts({ sale: sale({ platformBps: 500, policyVersion: 1 }) }));
    expect(a).toContain("10% of the sale price");
    expect(a).not.toContain("5% of the sale price");
    expect(b).toContain("5% of the sale price");
    expect(a).not.toEqual(b);
  });

  it("names each work's own royalty", () => {
    const body = saleBody(
      facts({
        sale: sale({
          works: [
            { title: "Monsoon", royaltyBps: 725 },
            { title: "Dusk", royaltyBps: 0 },
          ],
        }),
      })
    );
    expect(body).toContain("Monsoon 7.25%");
    expect(body).toContain("Dusk 0%");
    expect(body).not.toContain("6.5%");
  });

  it("falls back to the policy's default royalty when no work is attached yet", () => {
    expect(saleBody(facts())).toContain("6.5% unless you set a different rate");
  });

  it("leaves out the curator sentence when the policy has no curator share", () => {
    expect(saleBody(facts({ sale: sale({ curatorShareBps: 0 }) }))).not.toContain("curator");
  });

  it("no longer carries the old fixed figures", () => {
    const text = agreementText(facts());
    expect(text).not.toContain("15%");
    expect(text).not.toContain("1% to the platform");
    expect(text).not.toContain("4% of the price");
  });

  it("says no policy is in force when there is none", () => {
    expect(saleBody(facts({ sale: null }))).toMatch(/No commission policy is in force/);
  });
});

describe("booking-step preview", () => {
  it("uses the same sale clause as the signed text", () => {
    const signed = agreementClauses(facts());
    const preview = previewClauses(facts());
    expect(preview.slice(0, 6)).toEqual(signed.slice(0, 6));
  });

  it("does not claim a signature: that happens once, after payment", () => {
    const signing = previewClauses(facts()).find((c) => c.heading === "7. Signing");
    expect(signing?.body).toMatch(/after payment/);
    expect(signing?.body).not.toMatch(/Signed electronically/);
    expect(signing?.body).not.toContain("Meera Rao");
  });
});
