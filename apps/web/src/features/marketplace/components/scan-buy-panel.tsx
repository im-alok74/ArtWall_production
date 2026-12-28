import Link from "next/link";

import type { ScanLanding } from "@/features/marketplace/scan-landing";

/**
 * The scan landing's way to the artwork page (Bible rule 37). Server
 * component; the facts come from loadScanLanding. Callers render it only when
 * that returned a panel, so a private work never reaches here.
 */
export function ScanBuyPanel({ landing }: { landing: ScanLanding }) {
  return (
    <div className="border-hairline mt-6 border-t pt-6" data-testid="scan-buy-panel">
      {landing.priceLabel && <p className="text-xl font-medium">{landing.priceLabel}</p>}
      <p className="text-ink-muted mt-1 text-xs">{landing.provenance}</p>
      <Link href={landing.href} className="studio-button mt-4 w-full sm:w-auto">
        {landing.cta}
      </Link>
    </div>
  );
}
