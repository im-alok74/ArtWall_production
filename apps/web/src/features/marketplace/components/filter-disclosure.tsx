"use client";

import { useId, useState, type ReactNode } from "react";

/**
 * The secondary discover filters (medium, category, price, sort, checkboxes).
 *
 * On a phone they stacked into seven full-width rows, so the first screen was
 * all form and no art. Below `sm` they now sit behind a "Filters" button; from
 * `sm` up the wrapper is `display: contents`, so the fields are plain items of
 * the form's flex row again and the desktop layout is unchanged. Hidden fields
 * are still inside the form, so a search keeps every filter already set.
 */
export function FilterDisclosure({
  activeCount,
  children,
}: {
  activeCount: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="border-hairline-strong min-h-11 flex-1 rounded-md border px-4 py-2 text-base sm:hidden"
      >
        {open ? "Hide filters" : "Filters"}
        {activeCount > 0 && ` (${activeCount})`}
      </button>
      <div
        id={id}
        className={`${open ? "flex" : "hidden"} order-last w-full flex-wrap gap-3 sm:contents`}
      >
        {children}
      </div>
    </>
  );
}
