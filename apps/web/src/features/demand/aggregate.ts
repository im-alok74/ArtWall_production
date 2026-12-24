import "server-only";

import { getSql } from "@/lib/db";
import { MAX_HALF_LIVES } from "@/features/demand/score";
import { DEFAULT_HALF_LIFE_DAYS } from "@/features/demand/weights";

/**
 * Demand Engine aggregation job (PERF-3.04).
 *
 * PERF-3.04 requires "the Demand Engine aggregation runs as a scheduled or
 * incremental job, not per request, and demand reads are served from the
 * aggregate." DB-3.14 (migration 0045_db3_demand_engine.sql, branch
 * database-phase3-complete) landed the tables this job needs:
 * `demand_signals` (event-level, append-only) and `demand_aggregates` (one
 * row per artwork, upserted here) — same column names this file's own
 * "ASSUMED SCHEMA" comment guessed, so no interface change was needed, only
 * un-stubbing the query below.
 *
 * Wired into `src/app/api/cron/demand-aggregate/route.ts` (PERF-3.04, same
 * `runCron` pattern as every other job in that directory), scheduled daily
 * in `vercel.json`.
 *
 * The artist unlock threshold (see `content.ts`'s "Demand-Triggered Sale"
 * copy) is not yet a stored per-artwork column anywhere in this codebase;
 * `threshold_crossed_at` is left null until a real threshold source exists,
 * rather than hardcoding a guessed number into this job.
 */

export interface DemandAggregateRow {
  artworkId: string;
  score: number;
  /** Whatever DB-3.14 defines as the unlock threshold check; recomputed here so a stale aggregate never reports "unlocked" past a raised threshold. */
  thresholdCrossedAt: string | null;
  computedAt: string;
}

/**
 * Runs the aggregation and upserts one row per artwork into demand_aggregates
 * (DB-3.14), the table demand reads should be served from instead of
 * computing live.
 *
 * The score is Bible §43's Σ(weight × value × confidence × recency_decay),
 * computed in one statement and rounded to whole points (the column is an
 * integer, DB-2.08); `demandScore` in score.ts is the same formula in
 * TypeScript and the DB test holds the two to each other. Because decay
 * depends on today's date, every run recomputes every artwork from its full
 * signal log, so a work nobody has looked at for a month drifts down on its
 * own.
 *
 * Weights come from the open `demand_weight_versions` row (Bible §43,
 * migration 0125), not from the weight snapshotted on each signal, so a newly
 * published version re-weights every signal on the next run. The snapshot is
 * the fallback for a signal type the open version does not list.
 *
 * threshold_crossed_at is preserved once set (coalesce against the existing
 * row) — a stale aggregate must never un-cross a threshold just because this
 * job re-ran before a real per-artist threshold config exists; it also never
 * sets it in the first place yet (no threshold column exists anywhere to
 * compare against), so it stays null until that lands.
 */
export async function runDemandAggregation(): Promise<{ processed: number }> {
  const rows = (await getSql()`
    insert into demand_aggregates (artwork_id, score, threshold_crossed_at, computed_at)
    select
      s.artwork_id,
      -- Bible §43, the same formula as demandScore() in score.ts:
      -- weight x value x confidence x 0.5 ^ (age / half-life).
      round(coalesce(sum(
        coalesce((w.weights ->> s.signal_type)::double precision, s.weight)
        * s.value
        * coalesce((w.confidences ->> s.signal_type)::double precision, 1)
        * power(
            0.5::double precision,
            least(
              greatest(extract(epoch from (now() - s.recorded_at)), 0)::double precision
                / (86400.0 * coalesce(w.half_life_days, ${DEFAULT_HALF_LIFE_DAYS}::integer)),
              ${MAX_HALF_LIVES}::double precision
            )
          )
      ), 0))::integer as score,
      null::timestamptz as threshold_crossed_at,
      now()
    from demand_signals s
    left join demand_weight_versions w on w.effective_to is null
    group by s.artwork_id
    on conflict (artwork_id) do update set
      score = excluded.score,
      threshold_crossed_at = coalesce(demand_aggregates.threshold_crossed_at, excluded.threshold_crossed_at),
      computed_at = excluded.computed_at
    returning artwork_id
  `) as { artworkId: string }[];
  return { processed: rows.length };
}

/**
 * FE-3.06: the demand meter UI's read side. `demand_aggregates` has no
 * stored "max score" anywhere (no threshold config exists yet either — see
 * this file's header comment), so the meter is relative: this artwork's
 * score against the highest score currently in the table. A single
 * artwork's score with no context ("score: 11") tells a visitor nothing;
 * the max lets the UI draw a fill bar without inventing a scale the
 * database doesn't define.
 */
export interface DemandSignal {
  score: number;
  maxScore: number;
  thresholdCrossed: boolean;
}

export async function loadDemandSignal(artworkId: string): Promise<DemandSignal> {
  const rows = (await getSql()`
    select
      coalesce((select score from demand_aggregates where artwork_id = ${artworkId}), 0) as "score",
      coalesce((select max(score) from demand_aggregates), 0) as "maxScore",
      exists(
        select 1 from demand_aggregates
        where artwork_id = ${artworkId} and threshold_crossed_at is not null
      ) as "thresholdCrossed"
  `) as { score: number; maxScore: number; thresholdCrossed: boolean }[];
  const row = rows[0];
  return {
    score: row?.score ?? 0,
    maxScore: row?.maxScore ?? 0,
    thresholdCrossed: row?.thresholdCrossed ?? false,
  };
}
