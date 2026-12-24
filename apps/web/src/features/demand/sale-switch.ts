import "server-only";

import { features } from "@/config/site";
import { getSql } from "@/lib/db";

/**
 * Whether the demand aggregation job may open exhibited works for sale
 * (Patent Cluster 2). Two keys, both needed:
 *   - DEMAND_TRIGGERED_SALE_ENABLED, the deployment gate (`features`), and
 *   - demand_sale_settings.triggered_sale_enabled (0131), the switch an
 *     Analytics Admin flips on the Demand Engine page.
 *
 * Read fresh on every run. Fails closed: if the switch cannot be read, no new
 * sale is triggered. That only delays a trigger to a later run; it never
 * closes a sale that has already opened.
 */
export async function triggeredSaleEnabled(): Promise<boolean> {
  if (!features.demandTriggeredSale) return false;
  return (await readSaleSwitch()).enabled;
}

export interface SaleSwitch {
  enabled: boolean;
  changedAt: Date | null;
}

export async function readSaleSwitch(): Promise<SaleSwitch> {
  try {
    const rows = (await getSql().query(
      `select triggered_sale_enabled, changed_at from demand_sale_settings where id = 1`,
      []
    )) as { triggered_sale_enabled: boolean; changed_at: string | Date | null }[];
    const row = rows[0];
    if (!row) return { enabled: false, changedAt: null };
    return { enabled: Boolean(row.triggered_sale_enabled), changedAt: row.changed_at ? new Date(row.changed_at) : null };
  } catch (error) {
    console.error("[demand] Could not read the triggered-sale switch; treating it as off", error);
    return { enabled: false, changedAt: null };
  }
}
