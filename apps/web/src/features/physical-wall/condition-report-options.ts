/**
 * Condition report vocabulary (migration 0124, Bible §87).
 *
 * Its own module because the "use server" actions file may only export async
 * functions, and the client form needs these lists too.
 */

export const CONDITION_STAGES = ["before", "after"] as const;
export type ConditionStage = (typeof CONDITION_STAGES)[number];

export const CONDITION_GRADES = ["excellent", "good", "fair", "damaged"] as const;
export type ConditionGrade = (typeof CONDITION_GRADES)[number];

export const CONDITION_STAGE_LABELS: Record<ConditionStage, string> = {
  before: "Before (on arrival, ahead of installing)",
  after: "After (on de-installation)",
};

export const CONDITION_GRADE_LABELS: Record<ConditionGrade, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  damaged: "Damaged",
};

/** Condition photos are uploaded to this Cloudinary folder (same as pw_condition_photos). */
export const CONDITION_PHOTO_FOLDER = "artwall/condition";

/**
 * Photo public ids pasted into the form, one per line or comma separated.
 * Blank entries are dropped and duplicates collapse, order kept.
 */
export function parsePhotoPublicIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,]/)) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}

/** Every id must sit in the condition folder, so a report can only point at its own evidence. */
export function photoIdsInConditionFolder(ids: readonly string[]): boolean {
  return ids.every((id) => id.startsWith(`${CONDITION_PHOTO_FOLDER}/`) && !id.includes(".."));
}
