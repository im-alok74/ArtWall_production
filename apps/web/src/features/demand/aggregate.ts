import "server-only";

import { demandLabel, type DemandLabel } from "@/features/demand/label";
import { getSql } from "@/lib/db";
import { MAX_HALF_LIVES } from "@/features/demand/score";
import { triggeredSaleEnabled } from "@/features/demand/sale-switch";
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
 * Patent Cluster 2, the demand-triggered sale: when an exhibited work's
 * score reaches the threshold `demand_threshold_for()` resolves for it
 * (migration 0127: venue, art form, or the platform default), the job sets
 * `threshold_crossed_at`. The cart, checkout and artwork page already treat
 * that column as "this exhibited work may now be bought". Gated by
 * `triggeredSaleEnabled()`: the DEMAND_TRIGGERED_SALE_ENABLED deployment gate
 * and the admin switch in demand_sale_settings (0131), both on.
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
 * threshold_crossed_at is set the first run an exhibited work's score reaches
 * its threshold, and preserved after that (coalesce against the existing row):
 * a sale that has opened is never closed again by a score that later decays,
 * a raised threshold, or the work coming off the wall. Only works whose
 * `exhibition_status` is scheduled or on_display can trigger; a work that is
 * not exhibited is governed by ordinary listing rules and has nothing to
 * unlock.
 */
export async function runDemandAggregation(
  options: { triggeredSale?: boolean } = {}
): Promise<{ processed: number; triggered: number }> {
  const triggeredSale = options.triggeredSale ?? (await triggeredSaleEnabled());
  const rows = (await getSql()`
    with scores as (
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
        ), 0))::integer as score
      from demand_signals s
      left join demand_weight_versions w on w.effective_to is null
      -- 0139: a test listing is the team buying its own ₹1 work, not demand.
      -- Scoring it would put it on Trending and could open an exhibited sale.
      where not exists (select 1 from artworks t where t.id = s.artwork_id and t.is_test_listing)
      group by s.artwork_id
    )
    insert into demand_aggregates (artwork_id, score, threshold_crossed_at, computed_at)
    select
      sc.artwork_id,
      sc.score,
      case
        when ${triggeredSale}::boolean
          and a.exhibition_status in ('scheduled', 'on_display')
          and sc.score >= demand_threshold_for(sc.artwork_id)
        then now()
      end,
      now()
    from scores sc
    left join artworks a on a.id = sc.artwork_id
    on conflict (artwork_id) do update set
      score = excluded.score,
      threshold_crossed_at = coalesce(demand_aggregates.threshold_crossed_at, excluded.threshold_crossed_at),
      computed_at = excluded.computed_at
    returning artwork_id, (threshold_crossed_at = computed_at) as "triggeredNow"
  `) as { artworkId: string; triggeredNow: boolean | null }[];
  return { processed: rows.length, triggered: rows.filter((r) => r.triggeredNow === true).length };
}

/**
 * The artwork page's read side (FE-3.06, Bible §44). Returns the public label
 * and the sale boolean, never a number: the score and the threshold are read
 * here, turned into a label by `demandLabel`, and dropped. A caller cannot
 * leak what it was never given.
 */
export interface DemandStatus {
  label: DemandLabel | null;
  /** The demand-triggered sale has fired. Pass this, and only this, to `purchasability`. */
  thresholdCrossed: boolean;
}

const NO_DEMAND: DemandStatus = { label: null, thresholdCrossed: false };

export async function loadDemandStatus(artworkId: string): Promise<DemandStatus> {
  try {
    const rows = (await getSql()`
      select
        coalesce(d.score, 0) as "score",
        demand_threshold_for(${artworkId}) as "threshold",
        (d.threshold_crossed_at is not null) as "thresholdCrossed",
        coalesce(a.exhibition_status in ('scheduled', 'on_display'), false) as "exhibited"
      from (select 1) one
      left join demand_aggregates d on d.artwork_id = ${artworkId}
      left join artworks a on a.id = ${artworkId}
    `) as { score: number; threshold: number | null; thresholdCrossed: boolean; exhibited: boolean }[];
    const row = rows[0];
    if (!row) return NO_DEMAND;
    return {
      label: demandLabel(row),
      thresholdCrossed: row.thresholdCrossed,
    };
  } catch (error) {
    // Degrade to "no demand": Inquire only, never an unearned Buy Now.
    console.error("[demand] status unavailable", error);
    return NO_DEMAND;
  }
}
