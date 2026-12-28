import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";

import { getArtworks } from "@/app/actions/artworks";
import { StudioPageHeader } from "@/components/dashboard/studio-shell";
import { buildControlCenter } from "@/features/artworks/control-center";
import { ArchiveArtworkButton } from "@/features/artworks/components/archive-artwork-button";
import { isArtworkBlocked, loadTrustDimensionLevels, loadTrustDimensions } from "@/features/policy/trust";
import { db } from "@/lib/db/index";
import { artworkRoyalties } from "@/lib/db/schema";

export const metadata = { title: "Artwork control center", robots: { index: false } };

/**
 * Bible Part 2 §19: the Artwork Control Center. Every state domain on its own
 * panel, with the action that moves it. What each panel says comes from
 * buildControlCenter (pure, tested); this page only loads the facts.
 */
export default async function ArtworkControlCenterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Owner-scoped list, so someone else's id is simply not found.
  const artwork = (await getArtworks()).find((item) => item.id === id);
  if (!artwork) notFound();

  const [trust, levels, blocked, royaltyRows] = await Promise.all([
    loadTrustDimensions(id),
    loadTrustDimensionLevels(id),
    isArtworkBlocked(id),
    db.select({ bps: artworkRoyalties.royaltyBps }).from(artworkRoyalties).where(eq(artworkRoyalties.artworkId, id)).limit(1),
  ]);

  const panels = buildControlCenter({
    artworkId: id,
    lifecycleStatus: artwork.lifecycleStatus,
    isPublic: artwork.isPublic,
    availability: artwork.status,
    pricePaise: artwork.pricePaise,
    exhibitionStatus: artwork.exhibitionStatus,
    artworkBlocked: blocked,
    trust,
    coaTier: levels.coaTier,
    coaLevel: levels.coaLevel,
    provenanceLevel: levels.provenanceLevel,
    chainRegistered: levels.chainRegistered,
    bindingLevel: levels.bindingLevel,
    certificationPath: levels.certificationPath,
    royaltyBps: royaltyRows[0]?.bps ?? null,
  });
  const archived = artwork.lifecycleStatus === "archived";

  return (
    <div className="flex flex-col gap-8">
      <StudioPageHeader
        eyebrow="Artwork control center"
        title={artwork.title}
        description="Each part of this work is tracked on its own. None of them needs another: a work can be sold with no COA, bound with no exhibition, or recorded on-chain with no tag."
        action={
          <div className="flex flex-wrap items-center gap-4">
            {artwork.isPublic && (
              <Link href={`/artwork/${id}`} className="text-studio-ink inline-flex min-h-11 items-center text-sm underline">
                View public page
              </Link>
            )}
            <ArchiveArtworkButton id={id} archived={archived} />
          </div>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        {panels.map((panel) => (
          <section key={panel.key} aria-labelledby={`panel-${panel.key}`} className="studio-card flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 id={`panel-${panel.key}`} className="text-studio-ink text-sm font-semibold">
                {panel.title}
              </h2>
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${panel.ok ? "bg-green-500" : "bg-neutral-300"}`}
              />
            </div>
            <p className="text-studio-ink text-sm">{panel.state}</p>
            {panel.blockers.length > 0 && (
              <ul className="text-studio-muted list-disc space-y-1 pl-5 text-xs">
                {panel.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
            {panel.actions.length > 0 && (
              <div className="mt-auto flex flex-wrap gap-4 pt-1">
                {panel.actions.map((a) => (
                  <Link key={a.label} href={a.href} className="text-studio-ink inline-flex min-h-11 items-center text-sm underline">
                    {a.label}
                  </Link>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
