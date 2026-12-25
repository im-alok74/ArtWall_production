"use client";

import { useState, useTransition } from "react";

import { submitReport } from "./actions";

const REASONS = [
  ["stolen_copied", "Stolen or copied work"],
  ["offensive", "Offensive content"],
  ["misleading", "Fake or misleading"],
  ["impersonation", "Impersonation"],
  ["spam", "Spam"],
  ["ip_violation", "Intellectual property"],
  ["other", "Something else"],
] as const;

type Subject =
  | { subjectType: "artwork"; subjectId: string }
  | { subjectType: "exhibition"; subjectId: string }
  // A profile is reported by its public handle, the same key the page is served under.
  | { subjectType: "profile"; subjectId: string };

/**
 * A small "Report" control for a public artwork, exhibition or artist profile
 * (Bible §A9). Signed-out visitors are told to sign in by the action.
 */
export function ReportButton({ subjectType, subjectId }: Subject) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<(typeof REASONS)[number][0]>("stolen_copied");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  function send() {
    startTransition(async () => {
      const result = await submitReport({ subjectType, subjectId, reason, note });
      setMessage(result.ok ? "Thank you. We will look at this." : result.error);
      if (result.ok) setOpen(false);
    });
  }

  return (
    <div className="text-xs">
      <button type="button" className="text-ink-muted underline" onClick={() => setOpen((v) => !v)}>
        Report
      </button>
      {open && (
        <div className="border-hairline mt-2 flex max-w-sm flex-col gap-2 rounded border p-3">
          <label className="flex flex-col gap-1">
            Why are you reporting this?
            <select className="border-hairline rounded border p-1" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
              {REASONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Anything else we should know? (optional)
            <textarea className="border-hairline rounded border p-1" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="button" disabled={pending} onClick={send} className="self-start rounded border px-2 py-1 disabled:opacity-60">
            Send report
          </button>
        </div>
      )}
      {message && <p role="status" className="text-ink-muted mt-1">{message}</p>}
    </div>
  );
}
