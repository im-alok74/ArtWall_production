import type { Metadata } from "next";
import Link from "next/link";

import { requireRolePage } from "@/features/physical-wall/authorize";
import { listMyOwnedVenues } from "@/features/venue/actions";
import { WAAS_TIER_LABELS, type WaasTier } from "@/features/venue/tiers";

export const metadata: Metadata = { title: "Your venues", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** Venue Owner home (Bible §8 `/venue`): every venue this person owns. */
export default async function VenueHomePage() {
  await requireRolePage("artist", "/venue");
  const venues = await listMyOwnedVenues();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-5 py-12 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-signal text-eyebrow">Venue</p>
          <h1 className="font-heading text-display mt-2">Your venues</h1>
          <p className="text-ink-muted mt-2 max-w-xl text-sm">
            List the walls in your cafe, hotel or office. Artists exhibit on them and you earn a share of what sells.
          </p>
        </div>
        <Link href="/venue/register" className="bg-ember text-wall-paper text-small inline-flex h-10 items-center rounded-md px-4 font-medium">
          Register a venue
        </Link>
      </div>
      {venues.length === 0 ? (
        <p className="text-ink-muted text-sm">You don&rsquo;t own a venue on ArtWall yet.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {venues.map((v) => (
            <li key={v.id} className="border-hairline rounded-md border p-5">
              <Link href={`/venue/${v.id}`} className="font-heading text-card hover:underline">
                {v.name}
              </Link>
              <p className="text-ink-muted mt-1 text-sm">
                {v.city ?? "City not set"} · {WAAS_TIER_LABELS[v.waasTier as WaasTier]?.name ?? v.waasTier} plan ·{" "}
                {v.listed ? "listed on Walls" : "not listed yet"}
              </p>
              <p className="mt-3 text-sm">
                {v.wallCount} walls · {v.slotCount} slots · {v.liveCount} live now
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
