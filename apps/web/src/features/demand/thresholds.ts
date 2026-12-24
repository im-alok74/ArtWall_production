import { z } from "zod";

import { ARTWORK_CATEGORIES } from "@/features/marketplace/categories";

/**
 * Demand-triggered sale thresholds (Patent Cluster 2, Bible §42-44, 0127).
 *
 * Pure (no database), so the admin form, the server actions and the unit
 * tests share one definition of a valid threshold. Thresholds are internal
 * figures (§44): only the admin shell ever shows one.
 */

/** The platform default row 0127 seeds. It can be edited but never removed. */
export const DEFAULT_THRESHOLD_ID = "dth_default";

/**
 * Whole points, the same unit as demand_aggregates.score. The 0127 default is
 * 40 (about eight NFC taps). Ten thousand points is a couple of thousand
 * verified taps: anything above that is a typo, not a policy, and would quietly
 * mean "never".
 */
export const MIN_THRESHOLD = 1;
export const MAX_THRESHOLD = 10_000;

export const thresholdValueSchema = z
  .number({ error: "The threshold must be a number." })
  .int("The threshold is a whole number of points.")
  .min(MIN_THRESHOLD, `The threshold is at least ${MIN_THRESHOLD} point.`)
  .max(MAX_THRESHOLD, `The threshold cannot be more than ${MAX_THRESHOLD} points.`);

const justification = z
  .string({ error: "Write a justification." })
  .trim()
  .min(5, "Write a justification (at least 5 characters).")
  .max(500, "Keep the justification under 500 characters.");

/** An empty string from a form's "any" option means no scope on that axis. */
const blankToNull = (value: unknown) => (value === "" || value === undefined ? null : value);

export const saveThresholdSchema = z.object({
  venueId: z.preprocess(blankToNull, z.string().trim().min(1).max(100).nullable()),
  artForm: z.preprocess(
    blankToNull,
    z.enum(ARTWORK_CATEGORIES, { error: "Pick an art form from the list." }).nullable()
  ),
  threshold: thresholdValueSchema,
  note: z.string().trim().max(500, "Keep the note under 500 characters.").optional(),
  justification,
});

export type SaveThresholdInput = z.input<typeof saveThresholdSchema>;

export const deleteThresholdSchema = z.object({
  id: z.string().trim().min(1, "Choose a threshold.").max(100),
  justification,
});

export const saleSwitchSchema = z.object({
  enabled: z.boolean({ error: "Choose on or off." }),
  justification,
});

/** How a threshold's scope reads in the admin list, most specific first. */
export function scopeLabel(row: { venueName: string | null; artForm: string | null }): string {
  if (row.venueName && row.artForm) return `${row.venueName}, ${row.artForm}`;
  if (row.venueName) return `${row.venueName}, any art form`;
  if (row.artForm) return `Any venue, ${row.artForm}`;
  return "Platform default";
}
