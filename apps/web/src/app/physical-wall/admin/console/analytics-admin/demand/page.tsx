import type { Metadata } from "next";

import { getDemandThresholdSettings, listDemandWeightVersions } from "@/features/demand/actions";
import { DemandSaleAdmin } from "@/features/demand/components/demand-sale-admin";
import { DemandWeightsAdmin } from "@/features/demand/components/demand-weights-admin";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Demand Engine",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Analytics Admin: the Demand Engine's configurable weights (Bible §43) and
 * the demand-triggered sale's switch and thresholds (Patent Cluster 2).
 */
export default async function DemandWeightsPage() {
  await requireAnyAdminRolePage(["analytics_admin"], "/physical-wall/admin/console/analytics-admin/demand");
  const [versions, saleSettings] = await Promise.all([listDemandWeightVersions(), getDemandThresholdSettings()]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-display">Demand Engine</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm leading-6">
          Internal settings. Scores, weights and thresholds never appear on a public page; visitors only ever see a label.
        </p>
      </div>
      <DemandSaleAdmin settings={saleSettings} />
      <DemandWeightsAdmin versions={versions} />
    </div>
  );
}
