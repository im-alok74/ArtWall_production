import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { BookingTerms } from "@/features/physical-wall/agreement";
import { AgreementStep } from "@/features/physical-wall/components/agreement-step";

/**
 * Reported in the 2026-12-28 journey test: step 5 of the booking flow said
 * "I sign it electronically" but only set a checkbox in the browser. Nothing
 * was stored, and after payment the artist had to sign again with a typed
 * name. The typed name after payment is the one real signature (F20), so the
 * booking step must not claim one.
 */

const terms: BookingTerms = {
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
  sale: {
    policyVersion: 4,
    platformBps: 875,
    curatorShareBps: 0,
    defaultRoyaltyBps: 300,
    works: [{ title: "Monsoon", royaltyBps: 725 }],
  },
};

const html = renderToStaticMarkup(
  <AgreementStep terms={terms} agreed={false} onAgreedChange={() => {}} />
);

describe("booking step 5 (agreement)", () => {
  it("asks the artist to confirm they have read it, to sign after payment", () => {
    expect(html).toContain("I have read the agreement and will sign it after payment.");
  });

  it("does not claim a signature", () => {
    expect(html).not.toMatch(/sign it electronically/i);
    expect(html).not.toMatch(/signed electronically/i);
  });

  it("shows the policy's commission and the work's own royalty, not fixed figures", () => {
    expect(html).toContain("8.75% of the sale price");
    expect(html).toContain("commission policy version 4");
    expect(html).toContain("Monsoon 7.25%");
    expect(html).not.toContain("15%");
    expect(html).not.toContain("1% to the platform");
  });

  it("the flow's submit button holds the slots rather than signing", () => {
    const source = readFileSync(
      resolve(__dirname, "../components/booking-flow.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/Sign and hold/);
    expect(source).not.toMatch(/sign it electronically/i);
    expect(source).toMatch(/Hold these slots/);
  });
});
