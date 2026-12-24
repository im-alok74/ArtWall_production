"use client";

import { useActionState } from "react";

import { IDLE } from "@/features/physical-wall/action-state";
import { FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import {
  SLOT_STATUS_HELP,
  SLOT_STATUS_LABELS,
  SLOT_STATUSES,
  type SlotStatus,
} from "@/features/wallos/slot-status";
import { setSlotStatusForm } from "@/features/wallos/wall-manager/actions";

/**
 * Pause, resume or retire a slot (Bible §69 invariant 15). Retiring needs a
 * reason because it cannot be undone, and the server refuses it while a show
 * or booking is still on the slot.
 */
export function SlotStatusForm({ slotId, status }: { slotId: string; status: SlotStatus }) {
  const [state, action] = useActionState(setSlotStatusForm, IDLE);
  const current: SlotStatus =
    state.status === "ok" && typeof state.data === "string" && (SLOT_STATUSES as readonly string[]).includes(state.data)
      ? (state.data as SlotStatus)
      : status;

  if (current === "decommissioned") {
    return (
      <section className="border-hairline flex max-w-xl flex-col gap-2 rounded-md border p-5">
        <h2 className="font-heading text-card">Slot status: {SLOT_STATUS_LABELS.decommissioned}</h2>
        <p className="text-ink-muted text-sm">{SLOT_STATUS_HELP.decommissioned}</p>
        <FormStatus state={state} />
      </section>
    );
  }

  return (
    <form action={action} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
      <input type="hidden" name="slotId" value={slotId} />
      <h2 className="font-heading text-card">Slot status: {SLOT_STATUS_LABELS[current]}</h2>
      <p className="text-ink-muted text-sm">{SLOT_STATUS_HELP[current]}</p>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-ink-muted">Reason (needed to decommission)</span>
        <input name="reason" maxLength={500} className={inputClass} placeholder="Wall being demolished, venue closed…" />
      </label>
      <div className="flex flex-wrap gap-2">
        {SLOT_STATUSES.filter((s) => s !== current).map((s) => (
          <SubmitButton key={s} name="status" value={s} variant={s === "decommissioned" ? "danger" : "quiet"}>
            {s === "active" ? "Resume" : s === "paused" ? "Pause" : "Decommission"}
          </SubmitButton>
        ))}
      </div>
      <FormStatus state={state} />
    </form>
  );
}
