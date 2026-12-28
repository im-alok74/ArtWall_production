import { describe, expect, it } from "vitest";

import {
  RESALE_ELIGIBILITY_DETAIL,
  RESALE_ELIGIBILITY_LABEL,
  RESALE_ELIGIBILITY_VALUE,
  resaleEligibilityValue,
} from "@/features/policy/resale-eligibility";

/**
 * The trust panel's eligibility row reads artwork_transaction_eligibility,
 * which since 0118 is secondary-sale eligibility only. It must not read as
 * "you can't buy this" next to a working Buy now on a primary sale.
 */
describe("resale eligibility copy", () => {
  it("names resale, not transactions in general", () => {
    expect(RESALE_ELIGIBILITY_LABEL).toMatch(/resale/i);
    expect(RESALE_ELIGIBILITY_LABEL).not.toMatch(/transaction/i);
    expect(RESALE_ELIGIBILITY_DETAIL).toMatch(/not buying it now/);
  });

  it("never shows the bare 'Not yet eligible' that contradicted Buy now", () => {
    for (const value of Object.values(RESALE_ELIGIBILITY_VALUE)) {
      expect(value).not.toBe("Not yet eligible");
      expect(value).toMatch(/resale/i);
    }
  });

  it("says the work is open for resale when the view says eligible", () => {
    expect(resaleEligibilityValue({ transactionEligible: true, provenanceLevel: 3 })).toBe("Open for resale");
    expect(resaleEligibilityValue({ transactionEligible: true, provenanceLevel: 4 })).toBe("Open for resale");
  });

  it("points at blockchain provenance when the work is below P3", () => {
    for (const provenanceLevel of [0, 1, 2]) {
      expect(resaleEligibilityValue({ transactionEligible: false, provenanceLevel })).toBe(
        "Resale needs blockchain provenance"
      );
    }
  });

  it("falls back to a neutral line when provenance is there but something else is missing", () => {
    // P3 or P4 with the view still false: unpublished or the artist is not verified.
    expect(resaleEligibilityValue({ transactionEligible: false, provenanceLevel: 3 })).toBe("Not yet open for resale");
    expect(resaleEligibilityValue({ transactionEligible: false, provenanceLevel: 4 })).toBe("Not yet open for resale");
  });
});
