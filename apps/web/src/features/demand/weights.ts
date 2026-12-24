import { z } from "zod";

/**
 * Demand Engine signal weights (Bible §14, §43).
 *
 * §43 says the weights are configurable, so the live table is the open row of
 * `demand_weight_versions` (migration 0125), published by an Analytics or
 * Super Admin. What is here is the default: version 1 of that table was seeded
 * with exactly these numbers, and `recordDemandSignal` still copies the
 * default onto each `demand_signals` row as a snapshot.
 *
 * Bible §14's qualitative bands map onto the integer scale migration 0045
 * established (`view` = 1, `wishlist` = 3): LOW = 1 · MEDIUM = 3 · HIGH = 5.
 *
 * Pure (no database), so the admin form, the server action and the tests all
 * share one definition of a valid weight table.
 */
export const DEFAULT_SIGNAL_WEIGHTS = {
  /** Artwork page view. LOW. */
  view: 1,
  /** QR scan of a physical tag. MEDIUM. */
  scan: 3,
  /** NFC tap. HIGH — hardest to fake, §45. */
  nfc_tap: 5,
  /** Save / wishlist. MEDIUM. */
  wishlist: 3,
  /** Share. LOW. */
  share: 1,
  /** Inquiry about a work — "purchase intent", MEDIUM (§14, CHANGES-PLAN §22.3). */
  inquiry: 3,
  /** Buy click. HIGH. */
  buy_click: 5,
  /** Offer made. HIGH. */
  offer: 5,
} as const;

export type SignalType = keyof typeof DEFAULT_SIGNAL_WEIGHTS;

export const SIGNAL_TYPES = Object.keys(DEFAULT_SIGNAL_WEIGHTS) as SignalType[];

export type SignalWeights = Record<SignalType, number>;

/**
 * The largest weight an admin may set. Twenty times a page view is already a
 * very strong signal; a bigger number is far more likely a typo than a policy.
 */
export const MAX_SIGNAL_WEIGHT = 20;

const weight = z
  .number({ error: "Each weight must be a number." })
  .int("Weights are whole numbers.")
  .min(0, "A weight cannot be negative.")
  .max(MAX_SIGNAL_WEIGHT, `A weight cannot be more than ${MAX_SIGNAL_WEIGHT}.`);

/** Every signal type, each a whole number from 0 to MAX_SIGNAL_WEIGHT. Unknown keys are refused. */
export const signalWeightsSchema = z.strictObject(
  Object.fromEntries(SIGNAL_TYPES.map((type) => [type, weight])) as Record<SignalType, typeof weight>,
  { error: "Give a weight for every signal type, and nothing else." }
);

/**
 * Read a stored `weights` jsonb back into a full table. A type missing from
 * the stored version (a signal added after it was published) falls back to its
 * default, so the aggregate never silently drops a signal type.
 */
export function withDefaults(stored: unknown): SignalWeights {
  const out = { ...DEFAULT_SIGNAL_WEIGHTS } as SignalWeights;
  if (stored && typeof stored === "object") {
    for (const type of SIGNAL_TYPES) {
      const value = (stored as Record<string, unknown>)[type];
      if (typeof value === "number" && Number.isInteger(value) && value >= 0) out[type] = value;
    }
  }
  return out;
}

/**
 * How far each kind of signal can be trusted to be a real, interested person
 * (Bible §43's `confidence`, §45). Defaults, seeded by migration 0129 into the
 * same versioned row as the weights:
 *   - an NFC tap is verified by the chip's own cryptography: 1.0
 *   - a QR scan carries a server-signed token, but a photo of it scans too: 0.8
 *   - an anonymous page view is the easiest thing to fake: 0.3
 *   - signed-in actions sit in between, an offer (money on the table) at 1.0.
 */
export const DEFAULT_SIGNAL_CONFIDENCE: SignalWeights = {
  view: 0.3,
  scan: 0.8,
  nfc_tap: 1,
  wishlist: 0.7,
  share: 0.5,
  inquiry: 0.9,
  buy_click: 0.7,
  offer: 1,
};

/** A signal counts half as much after this many days (Bible §43 recency decay). */
export const DEFAULT_HALF_LIFE_DAYS = 14;
export const MIN_HALF_LIFE_DAYS = 1;
export const MAX_HALF_LIFE_DAYS = 365;

const confidence = z
  .number({ error: "Each confidence must be a number." })
  .min(0, "A confidence cannot be below 0.")
  .max(1, "A confidence cannot be above 1.");

/** Every signal type, each a factor from 0 to 1. */
export const signalConfidenceSchema = z.strictObject(
  Object.fromEntries(SIGNAL_TYPES.map((type) => [type, confidence])) as Record<SignalType, typeof confidence>,
  { error: "Give a confidence for every signal type, and nothing else." }
);

export const halfLifeDaysSchema = z
  .number({ error: "The half-life must be a number of days." })
  .int("The half-life is a whole number of days.")
  .min(MIN_HALF_LIFE_DAYS, `The half-life is at least ${MIN_HALF_LIFE_DAYS} day.`)
  .max(MAX_HALF_LIFE_DAYS, `The half-life is at most ${MAX_HALF_LIFE_DAYS} days.`);

/** A stored `confidences` jsonb as a full table; a missing or invalid entry falls back to its default. */
export function confidencesWithDefaults(stored: unknown): SignalWeights {
  const out = { ...DEFAULT_SIGNAL_CONFIDENCE };
  if (stored && typeof stored === "object") {
    for (const type of SIGNAL_TYPES) {
      const value = (stored as Record<string, unknown>)[type];
      if (typeof value === "number" && value >= 0 && value <= 1) out[type] = value;
    }
  }
  return out;
}
