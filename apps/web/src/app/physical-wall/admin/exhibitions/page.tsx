import type { Metadata } from "next";

import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { listExhibitionReviewQueue, listSlotOptions } from "@/features/exhibitions/review";
import { ExhibitionReviewQueue } from "@/features/exhibitions/review-queue";

export const metadata: Metadata = {
  title: "Exhibition review",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Bible §40-41: submitted shows are reviewed, matched to a wall slot,
 * installed and put live here. curator_admin (super_admin passes).
 */
export default async function ExhibitionReviewPage() {
  await requireAnyAdminRolePage(["curator_admin"], "/physical-wall/admin/exhibitions");
  const [items, slots] = await Promise.all([listExhibitionReviewQueue(), listSlotOptions()]);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-display">Exhibitions</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm">
          Review submitted shows, put a physical show on a wall slot, then mark it installing and
          live. Going live re-checks every work against the exhibition rules. Every step is logged
          under your name.
        </p>
      </div>
      <ExhibitionReviewQueue items={items} slots={slots} />
    </div>
  );
}
