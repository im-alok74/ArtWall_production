/**
 * WallOS slot status (migration 0120, Bible §69 invariant 15).
 *
 * Kept out of the "use server" action files because those may only export
 * async functions. The database enforces the same rules (slots_guard_status
 * and the three *_refuse_inactive_slot triggers); this module is what the UI
 * and the server action read so they can explain a refusal before the
 * database has to make it.
 */

export const SLOT_STATUSES = ["active", "paused", "decommissioned"] as const;

export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const SLOT_STATUS_LABELS: Record<SlotStatus, string> = {
  active: "Active",
  paused: "Paused",
  decommissioned: "Decommissioned",
};

export const SLOT_STATUS_HELP: Record<SlotStatus, string> = {
  active: "In service. It can be booked and matched to an exhibition.",
  paused: "Out of service for now. Nothing new goes on it; a show already up stays up.",
  decommissioned: "Retired for good. It never takes a show again and cannot be switched back.",
};

export function isSlotStatus(value: unknown): value is SlotStatus {
  return typeof value === "string" && (SLOT_STATUSES as readonly string[]).includes(value);
}

/** Only an active slot accepts a new exhibition, placement or booking. */
export function slotAcceptsExhibition(status: SlotStatus): boolean {
  return status === "active";
}

/**
 * Whether a slot may move from one status to another. Decommissioned is
 * terminal, so the code printed on that spot can never start meaning a
 * different, newly hung slot. Whether anything is still on the slot is a
 * separate check that needs the database.
 */
export function canChangeSlotStatus(from: SlotStatus, to: SlotStatus): boolean {
  if (from === to) return false;
  return from !== "decommissioned";
}
