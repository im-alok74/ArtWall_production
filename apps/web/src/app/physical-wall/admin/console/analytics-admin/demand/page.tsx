import type { Metadata } from "next";

import { listDemandWeightVersions } from "@/features/demand/actions";
import { DemandWeightsAdmin } from "@/features/demand/components/demand-weights-admin";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Demand weights",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** Analytics Admin: the Demand Engine's configurable weights (Bible §43). */
export default async function DemandWeightsPage() {
  await requireAnyAdminRolePage(["analytics_admin"], "/physical-wall/admin/console/analytics-admin/demand");
  const versions = await listDemandWeightVersions();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-display">Demand Engine</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm leading-6">
          Internal settings. Scores and weights never appear on a public page; visitors only ever see a label.
        </p>
      </div>
      <DemandWeightsAdmin versions={versions} />
    </div>
  );
}
