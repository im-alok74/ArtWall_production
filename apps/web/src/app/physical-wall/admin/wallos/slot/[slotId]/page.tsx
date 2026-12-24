import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { siteConfig } from "@/config/site";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { QrCode } from "@/features/physical-wall/components/qr-code";
import { qrUrl } from "@/features/physical-wall/qr";
import { ensureSlotQrToken, getSlotPublicView } from "@/features/wallos/slot-qr";
import { isSlotStatus } from "@/features/wallos/slot-status";
import { SlotStatusForm } from "@/features/wallos/slot-status-form";

export const metadata: Metadata = {
  title: "Slot QR label",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Printable permanent QR for one WallOS slot (Rule 22). Issued on first view,
 * then the same code forever; it points at the slot, never at an artwork.
 */
export default async function SlotQrPage({ params }: PageProps<"/physical-wall/admin/wallos/slot/[slotId]">) {
  const { slotId } = await params;
  await requireAnyAdminRolePage(["venue_admin"], `/physical-wall/admin/wallos/slot/${slotId}`);
  const [token, view] = await Promise.all([ensureSlotQrToken(slotId), getSlotPublicView(slotId)]);
  if (!token || !view) notFound();
  const url = qrUrl(token, process.env.NEXT_PUBLIC_APP_URL ?? siteConfig.url);

  return (
    <div className="flex flex-col items-start gap-6">
      <Link href="/physical-wall/admin/wallos" className="text-ink-muted text-sm hover:underline">
        ← WallOS hierarchy
      </Link>
      <div className="border-hairline flex flex-col items-center gap-3 rounded-md border p-8 print:border-0">
        <QrCode value={url} size={240} label={`QR code for ${view.venueName}, ${view.wallName}, slot ${view.slotLabel}`} />
        <p className="font-heading text-card">
          {view.wallName} · slot {view.slotLabel}
        </p>
        <p className="text-ink-muted text-sm">{view.venueName}</p>
        <p className="text-ink-muted text-xs">Scan to see what&rsquo;s on this wall</p>
      </div>
      <p className="text-ink-muted max-w-xl text-sm">
        This code is permanent and belongs to the slot. When a new exhibition goes live here, the
        same sticker shows it. Opens: <a href={`/wall/${view.slotId}`} className="underline">/wall/{view.slotId}</a>
      </p>
      <SlotStatusForm slotId={view.slotId} status={isSlotStatus(view.status) ? view.status : "active"} />
    </div>
  );
}
