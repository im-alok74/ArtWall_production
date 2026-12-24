import type { Metadata } from "next";
import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicExhibition } from "@/features/exhibitions/actions";
import { ExhibitionViewToggle } from "@/features/exhibitions/viewer3d/exhibition-view-toggle";
import { cachedCatalog } from "@/lib/catalog-cache";
import { JsonLd } from "@/components/seo/json-ld";
import { siteConfig } from "@/config/site";
import { exhibitionJsonLd } from "@/lib/public-json-ld";
import { ReportButton } from "@/features/reports/report-button";

// Keyed by id: exhibitions have no slug column. Only published ones resolve.
// Catalogue cache (PERF-2.06); also dedupes generateMetadata + the page.
const load = cachedCatalog(getPublicExhibition, "exhibition", 3600);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const exh = await load(id);
  if (!exh) return { title: "Exhibition not found", robots: { index: false, follow: false } };
  const title = `${exh.title} · ${exh.artistName}`;
  const description = exh.description ?? `An exhibition by ${exh.artistName} on ArtWall.`;
  const canonical = `/exhibitions/${id}`;
  return {
    title,
    description,
    // Without this the root layout's `canonical: "/"` is inherited and this
    // page tells Google it is a duplicate of the homepage.
    alternates: { canonical },
    // The image comes from opengraph-image.tsx beside this file.
    openGraph: { title, description, url: canonical, siteName: siteConfig.name },
  };
}

const fmt = (d: string) =>
  new Date(d).toLocaleDateString("en-IN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

export default async function ExhibitionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const exh = await load(id);
  if (!exh) notFound();

  return (
    <div className="mx-auto max-w-5xl px-6 pt-10 pb-16">
      <p className="text-ink-muted text-label tracking-wider uppercase">
        Exhibition · {exh.artistName}
      </p>
      <h1 className="text-display font-heading mt-3">{exh.title}</h1>
      {(exh.venue || exh.startDate) && (
        <p className="text-ink-muted mt-3">
          {[
            exh.venue,
            exh.startDate &&
              (exh.endDate
                ? `${fmt(exh.startDate)} – ${fmt(exh.endDate)}`
                : `From ${fmt(exh.startDate)}`),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {exh.description && (
        <p className="mt-6 max-w-2xl leading-7">{exh.description}</p>
      )}

      {exh.artworks.length === 0 ? (
        <p className="text-ink-muted mt-12">No works are on show yet.</p>
      ) : (
        <ExhibitionViewToggle
          artworks={exh.artworks.map((w) => ({
            id: w.id,
            title: w.title,
            imageUrl: w.imageUrl,
            artistName: w.artistName ?? w.artistHandle,
            medium: w.medium,
            year: w.year,
          }))}
          gallery={
            <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {exh.artworks.map((work) => (
                <li key={work.id}>
                  <Link href={`/artwork/${work.id}`} className="group block">
                    <div className="bg-band relative aspect-[4/3] overflow-hidden rounded-lg">
                      {work.imageUrl ? (
                        <Image
                          src={work.imageUrl}
                          alt={work.title}
                          fill
                          className="object-cover transition-transform group-hover:scale-105"
                          sizes="(min-width:1024px) 33vw, (min-width:640px) 50vw, 100vw"
                        />
                      ) : (
                        <div className="text-ink-muted flex h-full items-center justify-center text-sm">
                          No image
                        </div>
                      )}
                    </div>
                    <h2 className="mt-3 text-sm font-medium group-hover:underline">
                      {work.title}
                    </h2>
                    <p className="text-ink-muted text-xs">
                      {[work.medium, work.year].filter(Boolean).join(" · ")}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          }
        />
      )}

      {/* §A9. The owner id stays out of the public payload, so the button shows
          for everyone; submitReport refuses a report on your own exhibition. */}
      <div className="border-border mt-12 border-t pt-5">
        <ReportButton subjectType="exhibition" subjectId={exh.id} />
      </div>

      <JsonLd data={exhibitionJsonLd(id, exh)} />
    </div>
  );
}
