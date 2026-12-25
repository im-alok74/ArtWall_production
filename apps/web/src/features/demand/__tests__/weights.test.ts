import { describe, expect, it } from "vitest";

import {
  DEFAULT_SIGNAL_WEIGHTS,
  MAX_SIGNAL_WEIGHT,
  SIGNAL_TYPES,
  signalWeightsSchema,
  withDefaults,
} from "@/features/demand/weights";

describe("demand signal weights (Bible §43)", () => {
  it("keeps the Bible §14 bands as the default table", () => {
    expect(DEFAULT_SIGNAL_WEIGHTS).toEqual({
      view: 1,
      scan: 3,
      nfc_tap: 5,
      wishlist: 3,
      share: 1,
      inquiry: 3,
      buy_click: 5,
      offer: 5,
    });
  });

  it("accepts a full table of whole numbers in range", () => {
    const ok = signalWeightsSchema.safeParse({ ...DEFAULT_SIGNAL_WEIGHTS, view: 0, offer: MAX_SIGNAL_WEIGHT });
    expect(ok.success).toBe(true);
  });

  it("refuses a missing type, an unknown type, a fraction, a negative and an oversize weight", () => {
    const { view: _drop, ...missing } = DEFAULT_SIGNAL_WEIGHTS;
    void _drop;
    for (const bad of [
      missing,
      { ...DEFAULT_SIGNAL_WEIGHTS, dwell: 2 },
      { ...DEFAULT_SIGNAL_WEIGHTS, scan: 2.5 },
      { ...DEFAULT_SIGNAL_WEIGHTS, scan: -1 },
      { ...DEFAULT_SIGNAL_WEIGHTS, scan: MAX_SIGNAL_WEIGHT + 1 },
      { ...DEFAULT_SIGNAL_WEIGHTS, scan: "3" },
    ]) {
      expect(signalWeightsSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("fills a type a stored version does not list from the default", () => {
    const full = withDefaults({ view: 2 });
    expect(full.view).toBe(2);
    expect(full.nfc_tap).toBe(DEFAULT_SIGNAL_WEIGHTS.nfc_tap);
    expect(Object.keys(full).sort()).toEqual([...SIGNAL_TYPES].sort());
    expect(withDefaults(null)).toEqual(DEFAULT_SIGNAL_WEIGHTS);
    expect(withDefaults({ view: -4, scan: 1.5 })).toEqual(DEFAULT_SIGNAL_WEIGHTS);
  });
});
