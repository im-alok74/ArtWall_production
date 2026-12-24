import { describe, expect, it } from "vitest";

import { DEMAND_LABELS, demandLabel } from "@/features/demand/label";

const at = (score: number, extra: Partial<Parameters<typeof demandLabel>[0]> = {}) =>
  demandLabel({ score, threshold: 100, exhibited: true, thresholdCrossed: false, ...extra });

describe("demandLabel (Bible §44)", () => {
  it("shows nothing for low or no demand", () => {
    expect(at(0)).toBeNull();
    expect(at(39)).toBeNull();
  });

  it("bands by score / threshold", () => {
    expect(at(40)).toBe("High Interest");
    expect(at(74)).toBe("High Interest");
    expect(at(75)).toBe("Almost Available");
    expect(at(99)).toBe("Almost Available");
    expect(at(100)).toBe("Strong Demand");
    expect(at(1000)).toBe("Strong Demand");
  });

  it("never says Almost Available about a work that is already listed", () => {
    expect(at(80, { exhibited: false })).toBe("High Interest");
  });

  it("a triggered sale is Strong Demand whatever the score does afterwards", () => {
    expect(at(0, { thresholdCrossed: true })).toBe("Strong Demand");
    expect(at(10, { threshold: null, thresholdCrossed: true })).toBe("Strong Demand");
  });

  it("shows nothing when no threshold applies", () => {
    expect(at(500, { threshold: null })).toBeNull();
    expect(at(500, { threshold: 0 })).toBeNull();
  });

  it("only ever returns one of the three public labels", () => {
    for (let score = 0; score <= 200; score += 7) {
      for (const exhibited of [true, false]) {
        const label = at(score, { exhibited });
        if (label !== null) expect(DEMAND_LABELS).toContain(label);
      }
    }
  });
});
