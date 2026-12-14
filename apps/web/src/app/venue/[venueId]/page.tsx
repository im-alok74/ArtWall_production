import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getActor, hasVenueRole, requireRolePage } from "@/features/physical-wall/authorize";
import { getVenueDashboard } from "@/features/venue/actions";
import { WAAS_TIER_LABELS, type WaasTier } from "@/features/venue/tiers";
import { VenueDashboardForms } from "@/features/venue/venue-forms";
import { VENUE_TYPE_LABELS, type VenueType } from "@/features/wallos/wall-manager/venue-types";

export const metadata: Metadata = { title: "Venue dashboard", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** One venue, for its owner: walls, slots, what is live, plan, team. */
export default async function VenueDashboardPage({ params }: PageProps<"/venue/[venueId]">) {
  const { venueId } = await params;
  await requireRolePage("artist", `/venue/${venueId}`);
  // Not found, not forbidden: do not confirm a venue id to a non-owner.
  if (!(await hasVenueRole(await getActor(), venueId, "venue_owner"))) notFound();
  const data = await getVenueDashboard(venueId);
  if (!data) notFound();
  const tier = WAAS_TIER_LABELS[data.venue.waasTier as WaasTier];
  const live = data.walls.flatMap((w) => w.slots).filter((s) => s.live).length;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-5 py-12 sm:px-8">
      <Link href="/venue" className="text-ink-muted text-sm hover:underline">
        ← Your venues
      </Link>
      <div>
        <p className="text-signal text-eyebrow">
          {data.venue.venueType ? VENUE_TYPE_LABELS[data.venue.venueType as VenueType] : "Venue"}
          {data.venue.city ? ` · ${data.venue.city}` : ""}
        </p>
        <h1 className="font-heading text-display mt-2">{data.venue.name}</h1>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="border-hairline rounded-md border p-4">
          <dt className="text-ink-muted text-xs">Plan</dt>
          <dd className="mt-1 font-medium">{tier?.name ?? data.venue.waasTier}</dd>
          <dd className="text-ink-muted text-xs">{tier?.share}</dd>
        </div>
        <div className="border-hairline rounded-md border p-4">
          <dt className="text-ink-muted text-xs">On Walls search</dt>
          <dd className="mt-1 font-medium">{data.venue.listed ? "Listed" : "Not listed"}</dd>
          <dd className="text-ink-muted text-xs">Your Wall Manager lists it</dd>
        </div>
        <div className="border-hairline rounded-md border p-4">
          <dt className="text-ink-muted text-xs">Walls</dt>
          <dd className="mt-1 font-medium">{data.walls.length}</dd>
        </div>
        <div className="border-hairline rounded-md border p-4">
          <dt className="text-ink-muted text-xs">Live exhibitions</dt>
          <dd className="mt-1 font-medium">{live}</dd>
        </div>
      </dl>
      <VenueDashboardForms data={data} />
    </div>
  );
}
