import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { JsonLd } from "@/components/seo/json-ld";
import { siteConfig } from "@/config/site";
import { getPublicCuratorProfile } from "@/features/curators/public-profile";
import { formatBps } from "@/features/physical-wall/money";

// One read per request for generateMetadata and the page together.
const load = cache(getPublicCuratorProfile);

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const curator = await load(slug);
  if (!curator) return { title: "Curator not found", robots: { index: false, follow: false } };
  const title = `${curator.displayName} · Curator`;
  const description =
    curator.bio?.slice(0, 160) ??
    `${curator.displayName} curates ${curator.collections.length} ${
      curator.collections.length === 1 ? "collection" : "collections"
    } on ArtWall.`;
  const canonical = `/curator/${curator.id}`;
  return {
    title,
    description,
    alternates: { canonical },
    // The image comes from opengraph-image.tsx beside this file.
    openGraph: { type: "profile", title, description, url: canonical, siteName: siteConfig.name },
  };
}

export default async function CuratorProfilePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const curator = await load(slug);
  if (!curator) notFound();

  const canonicalUrl = `${siteConfig.url}/curator/${curator.id}`;

  return (
    <div className="mx-auto max-w-5xl px-6 py-16">
      <p className="text-signal text-eyebrow">ArtWall curator</p>
      <h1 className="font-heading text-display mt-3">{curator.displayName}</h1>
      {curator.bio && <p className="text-foreground/80 mt-6 max-w-2xl text-base leading-8">{curator.bio}</p>}

      <dl className="text-ink-muted mt-8 flex flex-wrap gap-x-10 gap-y-3 text-sm">
        <div>
          <dt className="text-xs tracking-wider uppercase">Collections</dt>
          <dd className="text-foreground mt-1 text-lg">{curator.collections.length}</dd>
        </div>
        {curator.consignmentCount > 0 && (
          <div>
            <dt className="text-xs tracking-wider uppercase">Works on consignment</dt>
            <dd className="text-foreground mt-1 text-lg">{curator.consignmentCount}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs tracking-wider uppercase">Agreed commission</dt>
          <dd className="text-foreground mt-1 text-lg">{formatBps(curator.commissionBps)}</dd>
        </div>
      </dl>

      <section className="mt-14">
        <p className="text-signal text-eyebrow">Curated collections</p>
        {curator.collections.length === 0 ? (
          <p className="border-border text-ink-muted mt-6 border p-10 text-center text-sm">
            This curator has not published a collection yet.
          </p>
        ) : (
          <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {curator.collections.map((c) => (
              <Link key={c.slug} href={`/collections/${c.slug}`} className="group border-border hover:bg-muted block border">
                <div className="bg-band relative aspect-[4/3] overflow-hidden">
                  {c.coverImageUrl ? (
                    <Image
                      src={c.coverImageUrl}
                      alt=""
                      fill
                      className="object-cover transition-transform duration-500 group-hover:scale-[1.02]"
                      sizes="(min-width: 1024px) 30vw, (min-width: 640px) 45vw, 100vw"
                    />
                  ) : (
                    <div className="text-ink-muted flex h-full items-center justify-center text-sm">No image</div>
                  )}
                </div>
                <div className="p-5">
                  <p className="text-ink-muted text-xs tracking-wider uppercase">
                    {c.isFeatured ? "Featured · " : ""}
                    {c.artworkCount} {c.artworkCount === 1 ? "work" : "works"}
                  </p>
                  <h2 className="font-heading text-card mt-2">{c.title}</h2>
                  {(c.thesis ?? c.description) && (
                    <p className="text-ink-muted mt-2 line-clamp-2 text-sm">{c.thesis ?? c.description}</p>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Person",
          "@id": canonicalUrl,
          name: curator.displayName,
          url: canonicalUrl,
          ...(curator.bio ? { description: curator.bio } : {}),
          jobTitle: "Curator",
          worksFor: { "@type": "Organization", name: siteConfig.name, url: siteConfig.url },
        }}
      />
    </div>
  );
}
