"use client";

import { useActionState } from "react";

import { IDLE } from "@/features/physical-wall/action-state";
import { FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import { fileConditionReportForm } from "@/features/physical-wall/actions/condition-reports";
import {
  CONDITION_GRADE_LABELS,
  CONDITION_GRADES,
  CONDITION_PHOTO_FOLDER,
  CONDITION_STAGE_LABELS,
  CONDITION_STAGES,
} from "@/features/physical-wall/condition-report-options";

export type ConditionReportSummary = {
  id: string;
  stage: string;
  grade: string;
  notes: string | null;
  createdAt: string;
};

/**
 * The condition reports on one exhibition or booking (Bible §87), and the
 * form to file another. Reports cannot be edited: a correction is a new
 * report, so the list reads as the history it is.
 */
export function ConditionReportsPanel({
  subjectType,
  subjectId,
  reports,
}: {
  subjectType: "exhibition" | "booking";
  subjectId: string;
  reports: ConditionReportSummary[];
}) {
  const [state, action] = useActionState(fileConditionReportForm, IDLE);
  const hasBefore = reports.some((r) => r.stage === "before");

  return (
    <details className="border-hairline mt-4 rounded-md border p-4" open={!hasBefore}>
      <summary className="cursor-pointer text-sm font-medium">
        Condition reports ({reports.length}){hasBefore ? "" : " · no 'before' report yet"}
      </summary>

      {reports.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {reports.map((r) => (
            <li key={r.id} className="text-ink-muted">
              <span className="text-ink font-medium">
                {r.stage === "before" ? "Before" : "After"} · {CONDITION_GRADE_LABELS[r.grade as keyof typeof CONDITION_GRADE_LABELS] ?? r.grade}
              </span>{" "}
              · {new Date(r.createdAt).toLocaleString("en-IN")}
              {r.notes ? ` · ${r.notes}` : ""}
            </li>
          ))}
        </ul>
      )}

      <form action={action} className="mt-4 flex flex-col gap-2">
        <input type="hidden" name="subjectType" value={subjectType} />
        <input type="hidden" name="subjectId" value={subjectId} />
        <div className="flex flex-wrap gap-2">
          <select name="stage" required defaultValue={hasBefore ? "after" : "before"} aria-label="Stage" className={`${inputClass} h-9 w-auto`}>
            {CONDITION_STAGES.map((s) => (
              <option key={s} value={s}>
                {CONDITION_STAGE_LABELS[s]}
              </option>
            ))}
          </select>
          <select name="grade" required defaultValue="good" aria-label="Grade" className={`${inputClass} h-9 w-auto`}>
            {CONDITION_GRADES.map((g) => (
              <option key={g} value={g}>
                {CONDITION_GRADE_LABELS[g]}
              </option>
            ))}
          </select>
        </div>
        <textarea
          name="notes"
          rows={2}
          maxLength={4000}
          placeholder="What you saw: frame, glazing, surface, hanging hardware (needed if damaged)"
          className={`${inputClass} h-auto py-2`}
        />
        <textarea
          name="photoPublicIds"
          rows={2}
          placeholder={`Photo public ids, one per line (${CONDITION_PHOTO_FOLDER}/…)`}
          className={`${inputClass} h-auto py-2`}
        />
        <div>
          <SubmitButton variant="quiet">File report</SubmitButton>
        </div>
        <FormStatus state={state} />
      </form>
    </details>
  );
}
