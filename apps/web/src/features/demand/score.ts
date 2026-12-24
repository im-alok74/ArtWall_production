import type { SignalWeights } from "@/features/demand/weights";

/**
 * The Demand Engine score (Bible §43):
 *
 *   Demand = Σ (weight × value × confidence × recency_decay)
 *
 * where recency_decay = 0.5 ^ (age / half-life). A signal recorded today counts
 * in full, one a half-life old counts half, two half-lives a quarter.
 *
 * Pure, so it is the reference the aggregation job's SQL is tested against
 * (aggregate.ts runs the same formula in the database, over every signal, in
 * one statement, and stores the total rounded to whole points; a DB test
 * checks the two agree).
 *
 * Bible §44: the number this returns is internal. Nothing public renders it.
 */

export interface ScoringPolicy {
  weights: SignalWeights;
  confidences: SignalWeights;
  halfLifeDays: number;
}

export interface ScoredSignal {
  signalType: string;
  value: number;
  recordedAt: Date;
  /** The weight snapshotted on the row when it was written; used only for a type the policy does not list. */
  snapshotWeight: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A signal type the policy does not list keeps full confidence, matching the
 * SQL's `coalesce(..., 1)`. Every signal the app writes is listed, so this only
 * covers rows written by hand or by an older build.
 */
const UNLISTED_CONFIDENCE = 1;

/**
 * Decay stops at this many half-lives (a factor under 1e-18, which is zero for
 * any score). Postgres raises an underflow error rather than returning 0 when
 * `power()` goes below the smallest double, so the SQL clamps here too and the
 * two stay identical.
 */
export const MAX_HALF_LIVES = 60;

/** 0.5 ^ (age / half-life). A future timestamp (clock skew) counts as now, never more than 1. */
export function recencyDecay(ageMs: number, halfLifeDays: number): number {
  if (!(halfLifeDays > 0)) throw new RangeError("halfLifeDays must be positive");
  if (!(ageMs > 0)) return 1;
  return Math.pow(0.5, Math.min(ageMs / (halfLifeDays * DAY_MS), MAX_HALF_LIVES));
}

function listed(table: SignalWeights, type: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(table, type) ? table[type as keyof SignalWeights] : undefined;
}

/** One signal's share of the score. */
export function signalContribution(signal: ScoredSignal, policy: ScoringPolicy, now: Date): number {
  const weight = listed(policy.weights, signal.signalType) ?? signal.snapshotWeight;
  const confidence = listed(policy.confidences, signal.signalType) ?? UNLISTED_CONFIDENCE;
  const decay = recencyDecay(now.getTime() - signal.recordedAt.getTime(), policy.halfLifeDays);
  return weight * signal.value * confidence * decay;
}

/** Σ of every signal's contribution. */
export function demandScore(signals: readonly ScoredSignal[], policy: ScoringPolicy, now: Date): number {
  let total = 0;
  for (const signal of signals) total += signalContribution(signal, policy, now);
  return total;
}
