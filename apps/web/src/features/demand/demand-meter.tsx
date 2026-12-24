import type { DemandLabel } from "@/features/demand/label";

/**
 * FE-3.06 / Bible §44: the Demand Engine's public face on an artwork page.
 *
 * It used to draw a fill bar of this work's score against the highest score in
 * the table, which put a relative number on a public page. §44 allows a label
 * and nothing else, so that is all this takes: it cannot render a score it is
 * never given.
 */
export function DemandMeter({ label }: { label: DemandLabel | null }) {
  if (!label) return null;
  return (
    <p className="border-hairline mt-4 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium">
      <span aria-hidden className="size-1.5 rounded-full bg-green-600" />
      {label}
    </p>
  );
}
