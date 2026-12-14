import type { Metadata } from "next";

import { requireRolePage } from "@/features/physical-wall/authorize";
import { RegisterVenueForm } from "@/features/venue/venue-forms";

export const metadata: Metadata = { title: "Register a venue", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function RegisterVenuePage() {
  await requireRolePage("artist", "/venue/register");
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-5 py-12 sm:px-8">
      <div>
        <p className="text-signal text-eyebrow">Venue</p>
        <h1 className="font-heading text-display mt-2">Register your venue</h1>
        <p className="text-ink-muted mt-2 max-w-xl text-sm">
          You become the venue&rsquo;s owner. Next you add walls and slots, and you can bring in a Wall Manager to run
          them day to day.
        </p>
      </div>
      <RegisterVenueForm />
    </div>
  );
}
