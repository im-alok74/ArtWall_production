import { describe, expect, it } from "vitest";

import {
  deleteThresholdSchema,
  MAX_THRESHOLD,
  MIN_THRESHOLD,
  saleSwitchSchema,
  saveThresholdSchema,
  scopeLabel,
  thresholdValueSchema,
} from "@/features/demand/thresholds";

const justification = "pilot venue baseline";

describe("demand-triggered sale threshold validation (Patent Cluster 2)", () => {
  it("accepts whole points from the minimum to the maximum", () => {
    for (const value of [MIN_THRESHOLD, 40, MAX_THRESHOLD]) {
      expect(thresholdValueSchema.safeParse(value).success).toBe(true);
    }
  });

  it("refuses zero, negatives, fractions, oversize values and strings", () => {
    for (const value of [0, -5, 40.5, MAX_THRESHOLD + 1, "40", Number.NaN, null]) {
      expect(thresholdValueSchema.safeParse(value).success).toBe(false);
    }
  });

  it("reads a blank venue or art form as 'any', the platform default scope", () => {
    const parsed = saveThresholdSchema.parse({ venueId: "", artForm: "", threshold: 40, justification });
    expect(parsed.venueId).toBeNull();
    expect(parsed.artForm).toBeNull();
    const omitted = saveThresholdSchema.parse({ threshold: 40, justification });
    expect(omitted.venueId).toBeNull();
    expect(omitted.artForm).toBeNull();
  });

  it("only takes an art form from the artwork category list", () => {
    expect(saveThresholdSchema.safeParse({ artForm: "sculpture", threshold: 80, justification }).success).toBe(true);
    const bad = saveThresholdSchema.safeParse({ artForm: "pottery", threshold: 80, justification });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0].message).toBe("Pick an art form from the list.");
  });

  it("needs a justification on every write", () => {
    expect(saveThresholdSchema.safeParse({ threshold: 40, justification: "  ok " }).success).toBe(false);
    expect(saveThresholdSchema.safeParse({ threshold: 40 }).success).toBe(false);
    expect(deleteThresholdSchema.safeParse({ id: "dth_x", justification: "x" }).success).toBe(false);
    expect(saleSwitchSchema.safeParse({ enabled: true, justification: "" }).success).toBe(false);
    expect(saleSwitchSchema.safeParse({ enabled: true, justification }).success).toBe(true);
  });

  it("refuses a switch value that is not a boolean", () => {
    expect(saleSwitchSchema.safeParse({ enabled: "true", justification }).success).toBe(false);
  });

  it("labels each scope", () => {
    expect(scopeLabel({ venueName: null, artForm: null })).toBe("Platform default");
    expect(scopeLabel({ venueName: "Jaipur Cafe", artForm: null })).toBe("Jaipur Cafe, any art form");
    expect(scopeLabel({ venueName: null, artForm: "sculpture" })).toBe("Any venue, sculpture");
    expect(scopeLabel({ venueName: "Jaipur Cafe", artForm: "sculpture" })).toBe("Jaipur Cafe, sculpture");
  });
});
