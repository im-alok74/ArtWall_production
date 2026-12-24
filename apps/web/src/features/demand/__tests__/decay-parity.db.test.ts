import { afterAll, describe, expect, it } from "vitest";

import { purgeTestData, q, tid } from "@/test/fixtures";
import { runDemandAggregation } from "@/features/demand/aggregate";
import { demandScore } from "@/features/demand/score";
import { confidencesWithDefaults, DEFAULT_HALF_LIFE_DAYS, DEFAULT_SIGNAL_CONFIDENCE, withDefaults } from "@/features/demand/weights";

afterAll(purgeTestData);

/**
 * Bible §43: the aggregation SQL and demandScore() are the same formula. This
 * holds them to each other on real rows with real timestamps, so neither can
 * drift without the other noticing.
 */
describe("demand score decay and confidence (Bible §43, 0129)", () => {
  it("seeds the open version with the default confidences and half-life", async () => {
    const [v1] = await q<{ confidences: Record<string, number>; half_life_days: number }>(
      `select confidences, half_life_days from demand_weight_versions where id = 'dwv_v1'`
    );
    expect(v1.confidences).toEqual(DEFAULT_SIGNAL_CONFIDENCE);
    expect(v1.half_life_days).toBe(DEFAULT_HALF_LIFE_DAYS);
  });

  it("the aggregate matches demandScore() for signals of different ages and types", async () => {
    const artworkId = tid("art");
    const rows: [string, number, number, number][] = [
      // signal_type, snapshot weight, value, age in days
      ["view", 1, 4, 0],
      ["scan", 3, 1, 3],
      ["nfc_tap", 5, 1, 14],
      ["wishlist", 3, 2, 40],
      ["offer", 5, 1, 400], // decays to effectively nothing, and must not underflow
      ["dwell", 2, 1, 1], // not in any version: snapshot weight, full confidence
    ];
    for (const [type, weight, value, days] of rows) {
      await q(
        `insert into demand_signals (artwork_id, signal_type, weight, value, recorded_at)
         values ($1, $2, $3, $4, now() - make_interval(days => $5))`,
        [artworkId, type, weight, value, days]
      );
    }

    await runDemandAggregation();

    const [agg] = await q<{ score: number; computed_at: Date }>(
      `select score, computed_at from demand_aggregates where artwork_id = $1`,
      [artworkId]
    );
    const [open] = await q<{ weights: unknown; confidences: unknown; half_life_days: number }>(
      `select weights, confidences, half_life_days from demand_weight_versions where effective_to is null`
    );
    const signals = await q<{ signal_type: string; weight: number; value: number; recorded_at: Date }>(
      `select signal_type, weight, value, recorded_at from demand_signals where artwork_id = $1`,
      [artworkId]
    );
    const expected = demandScore(
      signals.map((s) => ({ signalType: s.signal_type, value: s.value, recordedAt: s.recorded_at, snapshotWeight: s.weight })),
      { weights: withDefaults(open.weights), confidences: confidencesWithDefaults(open.confidences), halfLifeDays: open.half_life_days },
      agg.computed_at
    );

    expect(agg.score).toBeGreaterThan(0);
    // The column holds whole points (DB-2.08: no floating point columns).
    expect(agg.score).toBe(Math.round(expected));

    await q(`delete from demand_aggregates where artwork_id = $1`, [artworkId]);
  });

  it("an old signal counts less than the same signal today", async () => {
    const fresh = tid("art");
    const stale = tid("art");
    // value 100 so rounding to whole points does not hide the ratio.
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'scan', 3, 100)`, [fresh]);
    await q(
      `insert into demand_signals (artwork_id, signal_type, weight, value, recorded_at) values ($1, 'scan', 3, 100, now() - interval '28 days')`,
      [stale]
    );
    await runDemandAggregation();
    const scores = await q<{ artwork_id: string; score: number }>(
      `select artwork_id, score from demand_aggregates where artwork_id = any($1)`,
      [[fresh, stale]]
    );
    const by = Object.fromEntries(scores.map((r) => [r.artwork_id, r.score]));
    expect(by[stale]).toBeLessThan(by[fresh]);
    // Two half-lives at the default 14 days: about a quarter.
    expect(by[stale] / by[fresh]).toBeCloseTo(0.25, 2);
  });
});
