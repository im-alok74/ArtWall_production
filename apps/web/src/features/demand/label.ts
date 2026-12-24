/**
 * The only demand information a visitor ever sees (Bible §44).
 *
 * §44: "DO NOT SHOW EXACT THRESHOLD LOGIC PUBLICLY." Internally a work has a
 * score and a threshold; publicly it gets at most one of three labels, chosen
 * by how close the score is to the threshold. The bands are coarse on purpose:
 * a label that moved with every scan would teach anyone watching it how the
 * score works, which is the gaming §44 exists to prevent.
 *
 * Pure. The numbers go in, a label (or nothing) comes out, and only the label
 * leaves the server.
 */

export const DEMAND_LABELS = ["High Interest", "Almost Available", "Strong Demand"] as const;
export type DemandLabel = (typeof DEMAND_LABELS)[number];

/** Score / threshold at which each label starts. */
export const LABEL_BANDS = {
  highInterest: 0.4,
  almostAvailable: 0.75,
  strongDemand: 1,
} as const;

export interface DemandLabelInput {
  score: number;
  /** The threshold that applies to this work, or null when none is configured. */
  threshold: number | null;
  /** On exhibition, or about to be: the only works a demand-triggered sale can open. */
  exhibited: boolean;
  /** The sale has already been triggered (threshold_crossed_at is set). */
  thresholdCrossed: boolean;
}

export function demandLabel(input: DemandLabelInput): DemandLabel | null {
  if (input.thresholdCrossed) return "Strong Demand";
  if (input.threshold === null || !(input.threshold > 0) || !(input.score > 0)) return null;
  const ratio = input.score / input.threshold;
  if (ratio >= LABEL_BANDS.strongDemand) return "Strong Demand";
  // "Almost Available" is a promise about a sale opening, so only an exhibited
  // work (not for sale yet) can carry it. A listed work is already available.
  if (ratio >= LABEL_BANDS.almostAvailable && input.exhibited) return "Almost Available";
  if (ratio >= LABEL_BANDS.highInterest) return "High Interest";
  return null;
}
