import type { MetadataRoute } from "next";
import { and, asc, count, eq } from "drizzle-orm";

import {
  navItems,
  primaryCta,
  secondaryNavItems,
  visibleChildren,
} from "@/config/nav";
import { features, siteConfig } from "@/config/site";
import { artFormPath } from "@/features/marketplace/art-forms";
import { ARTWORK_CATEGORIES } from "@/features/marketplace/categories";
import { notBlocked } from "@/features/marketplace/not-blocked";
import { notTestListing } from "@/features/marketplace/not-test-listing";
import { db } from "@/lib/db/index";
import { artistProfiles, artworks, collections, curators, exhibitions } from "@/lib/db/schema";

// Regenerate hourly; otherwise the build-time snapshot never lists new work.
export const revalidate = 3600;

/**
 * Chunked (PERF-2.08): search engines take at most 50,000 URLs per sitemap.
 * /sitemap/0.xml is the static pages, artists, published exhibitions, public
 * collections and active curators; /sitemap/1.xml onwards are
 * artworks, 50k each. robots.ts lists every chunk. Each chunk is one bounded
 * query, and the whole thing is cached for an hour (`revalidate`).
 * ponytail: chunk 0 is capped at 50k in that order (static, artists, exhibitions,
 * collections); give them their own chunks if there are ever that many.
 */
const PER_SITEMAP = 50_000;

// A test listing (0139) keeps its own page but is never advertised.
const publicArtwork = and(eq(artworks.isPublic, true), eq(artistProfiles.published, true), notBlocked, notTestListing);

// Vercel Preview has no database on purpose (production secrets stay out of PR
// builds), so with none configured the sitemap lists the static pages only. A
// configured database that fails still fails the build.
const noDatabase = () => !process.env.DATABASE_URL;

export async function generateSitemaps() {
  if (noDatabase()) return [{ id: 0 }];
  const [{ n }] = await db
    .select({ n: count() })
    .from(artworks)
    .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
    .where(publicArtwork);
  const chunks = Math.ceil(n / PER_SITEMAP);
  return Array.from({ length: chunks + 1 }, (_, id) => ({ id }));
}

export default async function sitemap(props?: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const id = Number((await props?.id) ?? 0);
  if (id > 0) return artworkChunk(id);

  const routes = Array.from(
    new Set(
      [
        "/",
        "/artists",
        "/discover",
        // Bible §8 /art/:artform, one landing page per marketplace category.
        ...ARTWORK_CATEGORIES.map(artFormPath),
        ...navItems.map((item) => item.href),
        ...navItems.flatMap((item) =>
          visibleChildren(item, {
            physicalWallEnabled: features.physicalWall,
          }).map((child) => child.href)
        ),
        ...secondaryNavItems.map((item) => item.href),
        primaryCta.href,
      ].map((href) => href.split("#")[0] || "/")
    )
  );

  const staticEntries: MetadataRoute.Sitemap = routes.map((route) => ({
    url: new URL(route, siteConfig.url).toString(),
    lastModified: new Date(),
    changeFrequency: "weekly" as const,
    priority: route === "/" ? 1 : 0.8,
  }));

  if (noDatabase()) return staticEntries;

  // A swallowed DB error here used to ship a sitemap with every artist and
  // artwork silently missing. Log it and fail the request/build instead.
  let artists: { handle: string; updatedAt: Date }[];
  try {
    artists = await db
      .select({ handle: artistProfiles.handle, updatedAt: artistProfiles.updatedAt })
      .from(artistProfiles)
      .where(eq(artistProfiles.published, true))
      .orderBy(asc(artistProfiles.handle))
      .limit(PER_SITEMAP - staticEntries.length);
  } catch (error) {
    console.error("[sitemap] could not load artists", error);
    throw error;
  }

  const entry = (path: string, lastModified: Date) => ({
    url: new URL(path, siteConfig.url).toString(),
    lastModified,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  });
  const entries: MetadataRoute.Sitemap = [...staticEntries, ...artists.map((r) => entry(`/artist/${r.handle}`, r.updatedAt))];

  // Same visibility rules as the public pages: published exhibitions, public collections.
  try {
    const shows = await db
      .select({ id: exhibitions.id, updatedAt: exhibitions.updatedAt })
      .from(exhibitions)
      .where(eq(exhibitions.status, "published"))
      .orderBy(asc(exhibitions.id))
      .limit(PER_SITEMAP - entries.length);
    entries.push(...shows.map((r) => entry(`/exhibitions/${r.id}`, r.updatedAt)));
    const sets = await db
      .select({ slug: collections.slug, updatedAt: collections.updatedAt })
      .from(collections)
      .where(eq(collections.visibility, "public"))
      .orderBy(asc(collections.slug))
      .limit(PER_SITEMAP - entries.length);
    entries.push(...sets.map((r) => entry(`/collections/${r.slug}`, r.updatedAt)));
    // Active curators only; /curator/[slug] 404s for every other status.
    const curatorRows = await db
      .select({ id: curators.id, createdAt: curators.createdAt })
      .from(curators)
      .where(eq(curators.status, "active"))
      .orderBy(asc(curators.id))
      .limit(PER_SITEMAP - entries.length);
    entries.push(...curatorRows.map((r) => entry(`/curator/${r.id}`, r.createdAt)));
  } catch (error) {
    console.error("[sitemap] could not load exhibitions and collections", error);
    throw error;
  }

  return entries;
}

/**
 * Artworks for chunk `id` (1-based). Only works that are public AND whose artist
 * has published their profile; /artwork/[id] 404s for anything else.
 * ponytail: OFFSET scan, fine for an hourly job at tens of chunks; switch to
 * keyset on id if it ever gets slow.
 */
async function artworkChunk(id: number): Promise<MetadataRoute.Sitemap> {
  let rows: { id: string; updatedAt: Date }[];
  try {
    rows = await db
      .select({ id: artworks.id, updatedAt: artworks.updatedAt })
      .from(artworks)
      .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
      .where(publicArtwork)
      .orderBy(asc(artworks.id))
      .limit(PER_SITEMAP)
      .offset((id - 1) * PER_SITEMAP);
  } catch (error) {
    console.error("[sitemap] could not load artworks", error);
    throw error;
  }
  return rows.map((r) => ({
    url: new URL(`/artwork/${r.id}`, siteConfig.url).toString(),
    lastModified: r.updatedAt,
    changeFrequency: "monthly" as const,
    priority: 0.6,
  }));
}
