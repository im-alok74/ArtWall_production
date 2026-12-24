"use client";

import { useActionState } from "react";

import { IDLE } from "@/features/physical-wall/action-state";
import { FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import {
  advanceExhibitionForm,
  reviewExhibitionForm,
  type ReviewQueueItem,
  type SlotOption,
} from "@/features/exhibitions/review";

const STAGE_LABEL: Record<string, string> = {
  submitted: "Waiting for review",
  under_review: "In review",
  approved: "Approved, not scheduled",
  scheduled: "Scheduled",
  installing: "Installing",
  review: "Paused, owner asks to go live again",
};

export function ExhibitionReviewQueue({ items, slots }: { items: ReviewQueueItem[]; slots: SlotOption[] }) {
  if (items.length === 0) {
    return <p className="text-ink-muted text-sm">Nothing is waiting. Shows appear here when an artist submits one.</p>;
  }
  return (
    <ul className="flex flex-col gap-4">
      {items.map((item) => (
        <QueueCard key={item.id} item={item} slots={slots} />
      ))}
    </ul>
  );
}

function QueueCard({ item, slots }: { item: ReviewQueueItem; slots: SlotOption[] }) {
  const [reviewState, reviewAction] = useActionState(reviewExhibitionForm, IDLE);
  const [advanceState, advanceAction] = useActionState(advanceExhibitionForm, IDLE);
  const slotLabel = slots.find((s) => s.id === item.wallSlotId)?.label;
  return (
    <li className="border-hairline rounded-md border p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-card">{item.title}</h2>
        <span className="text-small text-ink-muted">
          {STAGE_LABEL[item.status] ?? item.status} · {item.kind === "virtual" ? "Online" : "Physical wall"}
        </span>
      </div>
      <p className="text-ink-muted mt-1 text-sm">
        By {item.ownerName || item.ownerEmail}
        {item.startDate && item.endDate ? ` · ${item.startDate} to ${item.endDate}` : ""}
        {item.venue ? ` · asked for: ${item.venue}` : ""}
      </p>
      <p className="mt-2 text-sm">Works: {item.artworks.map((a) => a.title).join(", ") || "none"}</p>
      {slotLabel && <p className="text-ink-muted mt-1 text-sm">Wall slot: {slotLabel}</p>}

      {(item.status === "submitted" || item.status === "under_review") && (
        <form action={reviewAction} className="mt-4 flex flex-col gap-2">
          <input type="hidden" name="exhibitionId" value={item.id} />
          <textarea name="note" rows={2} maxLength={1000} placeholder="Note to the artist (needed for changes or rejection)" className={inputClass} />
          <div className="flex flex-wrap gap-2">
            <SubmitButton name="verdict" value="approve">Approve</SubmitButton>
            <SubmitButton name="verdict" value="changes" variant="quiet">Ask for changes</SubmitButton>
            <SubmitButton name="verdict" value="reject" variant="danger">Reject</SubmitButton>
          </div>
          <FormStatus state={reviewState} />
        </form>
      )}

      {item.status === "approved" && (
        <form action={advanceAction} className="mt-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="exhibitionId" value={item.id} />
          <input type="hidden" name="to" value="scheduled" />
          {item.kind === "physical" && (
            <select name="slotId" required aria-label="Wall slot" defaultValue="" className={`${inputClass} h-9 flex-1`}>
              <option value="" disabled>
                {slots.length ? "Choose a wall slot…" : "No wall slots yet: add them in WallOS"}
              </option>
              {slots.map((s) => (
                <option key={s.id} value={s.id} disabled={s.status !== "active"}>
                  {s.label}
                </option>
              ))}
            </select>
          )}
          <SubmitButton>Schedule</SubmitButton>
          <FormStatus state={advanceState} />
        </form>
      )}

      {item.status === "review" && (
        <form action={advanceAction} className="mt-4 flex flex-wrap items-center gap-2">
          <input type="hidden" name="exhibitionId" value={item.id} />
          <input type="hidden" name="to" value="published" />
          <p className="text-ink-muted w-full text-sm">
            This show was paused (a binding, chain or content problem). Going live checks every work again.
          </p>
          <SubmitButton>Approve, live again</SubmitButton>
          <FormStatus state={advanceState} />
        </form>
      )}

      {(item.status === "scheduled" || item.status === "installing") && (
        <form action={advanceAction} className="mt-4 flex flex-wrap items-center gap-2">
          <input type="hidden" name="exhibitionId" value={item.id} />
          <input type="hidden" name="to" value={item.status === "scheduled" ? "installing" : "published"} />
          <SubmitButton>{item.status === "scheduled" ? "Mark installing" : "Go live"}</SubmitButton>
          <FormStatus state={advanceState} />
        </form>
      )}
    </li>
  );
}
