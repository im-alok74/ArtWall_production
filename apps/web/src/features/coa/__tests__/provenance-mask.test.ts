import { describe, expect, it } from "vitest";

import {
  isTokenId,
  maskProvenanceEvent,
  monthYearLabel,
  publicCertificateStatus,
  yearMonth,
} from "@/features/coa/provenance-mask";

describe("§A13 masking for /provenance/[tokenId]", () => {
  it("keeps the year and month only, in UTC", () => {
    expect(yearMonth("2026-11-30T23:30:00Z")).toBe("2026-11");
    expect(yearMonth(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
    expect(monthYearLabel("2026-11-03T10:00:00Z")).toBe("November 2026");
  });

  it("describes an event by its type, never by its free-text label", () => {
    const sold = maskProvenanceEvent({ id: "p1", eventType: "sold", occurredAt: "2026-06-15T09:00:00Z", anchored: true });
    expect(sold).toEqual({ id: "p1", title: "Acquired by a private collection", yearMonth: "2026-06", when: "June 2026", onChain: true });
    // The input has no label field to leak, and an unknown type stays neutral.
    expect(maskProvenanceEvent({ id: "p2", eventType: "gifted_to_ravi", occurredAt: "2026-06-15T09:00:00Z", anchored: false }).title).toBe(
      "Provenance record"
    );
    expect(maskProvenanceEvent({ id: "p3", eventType: "transferred", occurredAt: "2026-06-15T09:00:00Z", anchored: false }).title).toBe(
      "Ownership passed to a private collection"
    );
  });

  it("reads only minted and revoked as public certificate states", () => {
    expect(publicCertificateStatus("minted")).toMatch(/minted on-chain/);
    expect(publicCertificateStatus("revoked")).toBe("Revoked");
    expect(publicCertificateStatus("draft")).toBe("Unknown");
  });

  it("accepts a decimal uint256 token id and nothing else", () => {
    expect(isTokenId("7")).toBe(true);
    expect(isTokenId("1".repeat(78))).toBe(true);
    expect(isTokenId("1".repeat(79))).toBe(false);
    for (const bad of ["", "0x07", "-1", "1.5", "7 ", "abc"]) expect(isTokenId(bad)).toBe(false);
  });
});
