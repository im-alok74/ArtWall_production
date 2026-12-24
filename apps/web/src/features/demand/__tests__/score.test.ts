import { describe, expect, it } from "vitest";

import { demandScore, MAX_HALF_LIVES, recencyDecay, signalContribution, type ScoringPolicy } from "@/features/demand/score";
import { DEFAULT_HALF_LIFE_DAYS, DEFAULT_SIGNAL_CONFIDENCE, DEFAULT_SIGNAL_WEIGHTS } from "@/features/demand/weights";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-24T00:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const policy: ScoringPolicy = {
  weights: { ...DEFAULT_SIGNAL_WEIGHTS },
  confidences: { ...DEFAULT_SIGNAL_CONFIDENCE },
  halfLifeDays: DEFAULT_HALF_LIFE_DAYS,
};

describe("recencyDecay (Bible §43)", () => {
  it("is 1 for a fresh signal, a half after one half-life, a quarter after two", () => {
    expect(recencyDecay(0, 14)).toBe(1);
    expect(recencyDecay(14 * DAY, 14)).toBeCloseTo(0.5, 12);
    expect(recencyDecay(28 * DAY, 14)).toBeCloseTo(0.25, 12);
    expect(recencyDecay(7 * DAY, 7)).toBeCloseTo(0.5, 12);
  });

  it("never exceeds 1 for a timestamp in the future", () => {
    expect(recencyDecay(-5 * DAY, 14)).toBe(1);
  });

  it("stops at MAX_HALF_LIVES instead of underflowing", () => {
    expect(recencyDecay(10_000 * DAY, 1)).toBe(Math.pow(0.5, MAX_HALF_LIVES));
    expect(recencyDecay(10_000 * DAY, 1)).toBeGreaterThan(0);
  });

  it("refuses a zero or negative half-life", () => {
    expect(() => recencyDecay(DAY, 0)).toThrow(RangeError);
    expect(() => recencyDecay(DAY, -1)).toThrow(RangeError);
  });
});

describe("demandScore (Bible §43)", () => {
  it("weights a verified NFC tap above a signed QR scan above an anonymous view", () => {
    const one = (signalType: string) =>
      signalContribution({ signalType, value: 1, recordedAt: now, snapshotWeight: 0 }, policy, now);
    expect(one("nfc_tap")).toBe(5 * 1);
    expect(one("scan")).toBeCloseTo(3 * 0.8, 12);
    expect(one("view")).toBeCloseTo(1 * 0.3, 12);
  });

  it("is Σ weight × value × confidence × decay", () => {
    const score = demandScore(
      [
        { signalType: "view", value: 5, recordedAt: now, snapshotWeight: 1 },
        { signalType: "wishlist", value: 2, recordedAt: ago(14), snapshotWeight: 3 },
        { signalType: "nfc_tap", value: 1, recordedAt: ago(28), snapshotWeight: 5 },
      ],
      policy,
      now
    );
    expect(score).toBeCloseTo(1 * 5 * 0.3 + 3 * 2 * 0.7 * 0.5 + 5 * 1 * 1 * 0.25, 12);
  });

  it("uses the row's snapshot weight and full confidence for a type the policy does not list", () => {
    expect(
      signalContribution({ signalType: "dwell", value: 2, recordedAt: now, snapshotWeight: 4 }, policy, now)
    ).toBe(8);
  });

  it("does not let an inherited property name stand in for a signal type", () => {
    expect(
      signalContribution({ signalType: "toString", value: 1, recordedAt: now, snapshotWeight: 2 }, policy, now)
    ).toBe(2);
  });

  it("is zero for no signals, and a zero confidence silences a type", () => {
    expect(demandScore([], policy, now)).toBe(0);
    const muted = { ...policy, confidences: { ...policy.confidences, view: 0 } };
    expect(demandScore([{ signalType: "view", value: 100, recordedAt: now, snapshotWeight: 1 }], muted, now)).toBe(0);
  });
});
