import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getSlotPublicView } from "@/features/wallos/slot-qr";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  // Reached by scanning a sticker on a wall, not a page to index.
  robots: { index: false, follow: false },
};

/**
 * The public wall-slot page (Bible §33 `/wall/:slotId`). A permanent slot QR
 * lands here through /q/<token>: where you are, and what hangs on this slot
 * right now. An empty slot is a valid answer (Rule 21).
 */
export default async function WallSlotPage({ params }: PageProps<"/wall/[slotId]">) {
  const { slotId } = await params;
  const view = await getSlotPublicView(slotId);
  if (!view) notFound();

  return (
    <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
      <p className="text-signal text-eyebrow">
        {view.venueName}
        {view.city ? ` · ${view.city}` : ""}
      </p>
      <h1 className="font-heading text-display mt-3">
        {view.wallName}, slot {view.slotLabel}
      </h1>
      <p className="text-ink-muted mt-2 text-sm">{view.roomName}</p>

      {view.exhibition ? (
        <section className="mt-10">
          <p className="text-ink-muted text-sm">On this wall now</p>
          <h2 className="font-heading text-card mt-1">
            <Link href={`/exhibitions/${view.exhibition.id}`} className="hover:underline">
              {view.exhibition.title}
            </Link>
          </h2>
          {view.exhibition.endDate && (
            <p className="text-ink-muted mt-1 text-sm">Until {new Date(view.exhibition.endDate).toLocaleDateString("en-IN")}</p>
          )}
          <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {view.artworks.map((art) => (
              <li key={art.id} className="border-hairline rounded-md border p-4">
                <Link href={`/artwork/${art.id}`} className="flex flex-col gap-2 hover:underline">
                  {art.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={art.imageUrl} alt={art.title} className="aspect-square w-full rounded object-cover" />
                  )}
                  <span className="font-medium">{art.title}</span>
                  {art.artistName && <span className="text-ink-muted text-sm">{art.artistName}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section className="mt-10">
          <h2 className="font-heading text-card">This wall slot is free right now</h2>
          <p className="text-ink-muted mt-2 text-sm">
            Artists can show their work here. <Link href="/walls" className="underline">Find a wall</Link> or{" "}
            <Link href="/exhibitions" className="underline">see current exhibitions</Link>.
          </p>
        </section>
      )}
    </div>
  );
}
