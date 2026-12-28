/**
 * How the public wall page (/physical-wall/a/[id]) names where a work is.
 *
 * Three states, not two. A work's QR or link can land here before it ever
 * went up (booked, or never booked at all), and calling that "No longer on
 * the wall / Archived" told visitors it had come down when it never hung.
 * The archived wording is kept for a work that really did hang and was taken
 * down; `wasHung` comes from getPublicArtwork.
 *
 * Pure, so the page and its tests share one rule.
 */
export interface WallStatusCopy {
  eyebrow: string;
  position: string;
  /** Show the "this work has come down from the wall" note. */
  cameDown: boolean;
}

export function wallStatusCopy(work: { slotLabel: string; wasHung: boolean }): WallStatusCopy {
  if (work.slotLabel !== "") {
    return { eyebrow: `On the wall · slot ${work.slotLabel}`, position: `Slot ${work.slotLabel}`, cameDown: false };
  }
  if (work.wasHung) {
    return { eyebrow: "No longer on the wall", position: "Archived", cameDown: true };
  }
  return { eyebrow: "Not on a wall right now", position: "Not on a wall", cameDown: false };
}
