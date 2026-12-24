import "server-only";

import { and, desc, eq, getTableColumns, inArray, isNotNull, max, sql } from "drizzle-orm";

import { notBlocked } from "@/features/marketplace/not-blocked";
import { db } from "@/lib/db/index";
import { artistProfiles, artworks, collections, user } from "@/lib/db/schema";
import { canonicalCitySlug, cityName, citySlugVariants } from "@/lib/city-slug";

// The public shape of a profile: everything except the linked wallet address.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { walletAddress: _wallet, ...publicProfileColumns } = getTableColumns(artistProfiles);

type AuthUser = { id: string; name: string; email: string };

function handleFromName(name: string) {
  const compact = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return compact || "artist";
}

/** Create the private draft profile once, with a collision-safe reserved handle. */
export async function ensureArtistProfile(user: AuthUser) {
  const existing = await db
    .select()
    .from(artistProfiles)
    .where(eq(artistProfiles.userId, user.id))
    .limit(1);
  if (existing[0]) return existing[0];

  const baseHandle = handleFromName(user.name);
  const collision = await db
    .select({ userId: artistProfiles.userId })
    .from(artistProfiles)
    .where(eq(artistProfiles.handle, baseHandle))
    .limit(1);
  const handle = collision[0]
    ? // better-auth ids are mixed-case base62; the handle CHECK is ^[a-z0-9-]+$.
      `${baseHandle}-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8)}`
    : baseHandle;

  await db
    .insert(artistProfiles)
    .values({ userId: user.id, handle, displayName: user.name })
    .onConflictDoNothing();

  const created = await db
    .select()
    .from(artistProfiles)
    .where(eq(artistProfiles.userId, user.id))
    .limit(1);
  if (!created[0]) throw new Error("Unable to create artist profile");
  return created[0];
}

export async function getPublicArtistProfile(handle: string) {
  const profiles = await db
    .select(publicProfileColumns)
    .from(artistProfiles)
    .where(
      and(eq(artistProfiles.handle, handle), eq(artistProfiles.published, true))
    )
    .limit(1);
  const profile = profiles[0];
  if (!profile) return null;

  // The identity axis of the Bible §4 A0-A4 ladder (features/policy/artist-level.ts).
  // Read here rather than on the page so it shares the catalogue cache — it is
  // the same for every visitor, like the rest of this payload.
  const [identityRow] = await db
    .select({
      identityVerified: user.identityVerified,
      artistVerificationStatus: user.artistVerificationStatus,
    })
    .from(user)
    .where(eq(user.id, profile.userId))
    .limit(1);

  const publicArtworks = await db
    .select()
    .from(artworks)
    .where(
      and(eq(artworks.userId, profile.userId), eq(artworks.isPublic, true), notBlocked)
    )
    .orderBy(desc(artworks.createdAt));

  // Artist collections (series/portfolios) shown on the public profile — not
  // buyer or curator collections, which have no place on an artist's own page.
  const artistCollections = await db
    .select({
      id: collections.id,
      slug: collections.slug,
      title: collections.title,
      description: collections.description,
      isFeatured: collections.isFeatured,
    })
    .from(collections)
    .where(
      and(
        eq(collections.ownerId, profile.userId),
        eq(collections.type, "ARTIST"),
        eq(collections.visibility, "public")
      )
    )
    .orderBy(desc(collections.isFeatured), desc(collections.createdAt));

  return {
    profile,
    artworks: publicArtworks,
    collections: artistCollections,
    identity: {
      identityVerified: identityRow?.identityVerified ?? false,
      artistVerificationStatus: identityRow?.artistVerificationStatus ?? null,
    },
  };
}

export async function getPublishedArtistProfiles() {
  return db
    .select(publicProfileColumns)
    .from(artistProfiles)
    .where(eq(artistProfiles.published, true))
    .orderBy(desc(artistProfiles.publishedAt))
    .limit(36);
}

/**
 * The city slug of `artist_profiles.location`, in SQL. Same rule as
 * citySlugOf in lib/city-slug.ts: text before the first comma, lowercased,
 * runs of anything but a-z and 0-9 turned into one hyphen, hyphens trimmed.
 */
const citySlugSql = sql<string>`btrim(regexp_replace(lower(btrim(split_part(coalesce(${artistProfiles.location}, ''), ',', 1))), '[^a-z0-9]+', '-', 'g'), '-')`;

/**
 * Published artists in one city, for /artists/[city]. Null when the segment
 * names no city or no published artist lives there, so the page 404s instead
 * of serving an empty, indexable list.
 */
export async function getPublishedArtistsInCity(rawCity: string) {
  const slug = canonicalCitySlug(rawCity);
  if (!slug) return null;
  const artists = await db
    .select(publicProfileColumns)
    .from(artistProfiles)
    .where(and(eq(artistProfiles.published, true), inArray(citySlugSql, citySlugVariants(slug))))
    .orderBy(desc(artistProfiles.publishedAt), artistProfiles.handle)
    .limit(96);
  if (artists.length === 0) return null;
  return { slug, name: cityName(slug), artists };
}

/** One entry per city with a published artist, for the sitemap. Aliases fold into their current name. */
export async function getArtistCities(limit: number) {
  const rows = await db
    .select({ slug: citySlugSql, updatedAt: max(artistProfiles.updatedAt) })
    .from(artistProfiles)
    .where(and(eq(artistProfiles.published, true), isNotNull(artistProfiles.location)))
    .groupBy(citySlugSql)
    .limit(limit);
  const cities = new Map<string, Date>();
  for (const row of rows) {
    const slug = row.slug ? canonicalCitySlug(row.slug) : null;
    if (!slug) continue;
    const at = row.updatedAt ?? new Date(0);
    const seen = cities.get(slug);
    if (!seen || seen < at) cities.set(slug, at);
  }
  return [...cities].map(([slug, updatedAt]) => ({ slug, updatedAt }));
}
