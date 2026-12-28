import "server-only";

import { and, asc, count, desc, eq, inArray } from "drizzle-orm";

import { notBlocked } from "@/features/marketplace/not-blocked";
import { notTestListing } from "@/features/marketplace/not-test-listing";
import { db } from "@/lib/db/index";
import { artistProfiles, artworks, collectionArtworks, collections, consignments, curators } from "@/lib/db/schema";

/**
 * The public curator page, /curator/[slug] (Bible §8 `/curator/:slug`).
 *
 * The curators table has no slug column, so the slug is the curator id
 * (`cur_...`, already URL safe and stable for the life of the row). Adding a
 * human handle later only needs a lookup here; the links can stay.
 *
 * Only ACTIVE curators resolve. Pending, rejected and suspended ones 404, the
 * same rule getCuratorAttribution uses for the collection page.
 *
 * Rule 40 / §A13: nothing from the user row is read. No email, no phone, no
 * user id in the payload. The commission rate is shown because it already is
 * on every curated collection page (a buyer is owed it before buying).
 */

const SLUG = /^[A-Za-z0-9_-]{1,64}$/;

export interface PublicCuratorCollection {
  slug: string;
  title: string;
  description: string | null;
  thesis: string | null;
  isFeatured: boolean;
  artworkCount: number;
  coverImageUrl: string | null;
}

export interface PublicCuratorProfile {
  id: string;
  displayName: string;
  bio: string | null;
  commissionBps: number;
  collections: PublicCuratorCollection[];
  /** Active consignments on works that are public right now. */
  consignmentCount: number;
}

export function isCuratorSlug(slug: string): boolean {
  return SLUG.test(slug);
}

export async function getPublicCuratorProfile(slug: string): Promise<PublicCuratorProfile | null> {
  if (!isCuratorSlug(slug)) return null;

  const [curator] = await db
    .select({
      id: curators.id,
      userId: curators.userId,
      displayName: curators.displayName,
      bio: curators.bio,
      commissionBps: curators.commissionBps,
    })
    .from(curators)
    .where(and(eq(curators.id, slug), eq(curators.status, "active")))
    .limit(1);
  if (!curator) return null;

  const sets = await db
    .select({
      id: collections.id,
      slug: collections.slug,
      title: collections.title,
      description: collections.description,
      thesis: collections.thesis,
      isFeatured: collections.isFeatured,
      coverArtworkId: collections.coverArtworkId,
    })
    .from(collections)
    .where(
      and(eq(collections.ownerId, curator.userId), eq(collections.type, "CURATOR"), eq(collections.visibility, "public"))
    )
    .orderBy(desc(collections.isFeatured), desc(collections.createdAt));

  // Same visibility as the public collection page: public works by published
  // artists with no live block. Counted and covered from that set only, so a
  // hidden work never shows up as a cover or inflates a count.
  const works = sets.length
    ? await db
        .select({
          collectionId: collectionArtworks.collectionId,
          artworkId: artworks.id,
          imageUrl: artworks.imageUrl,
        })
        .from(collectionArtworks)
        .innerJoin(artworks, eq(collectionArtworks.artworkId, artworks.id))
        .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
        .where(
          and(
            inArray(
              collectionArtworks.collectionId,
              sets.map((s) => s.id)
            ),
            eq(artworks.isPublic, true),
            eq(artistProfiles.published, true),
            notBlocked,
            notTestListing
          )
        )
        .orderBy(asc(collectionArtworks.position))
    : [];

  const [{ n: consignmentCount }] = await db
    .select({ n: count() })
    .from(consignments)
    .innerJoin(artworks, eq(consignments.artworkId, artworks.id))
    .where(
      and(eq(consignments.galleryUserId, curator.userId), eq(consignments.status, "active"), eq(artworks.isPublic, true), notBlocked, notTestListing)
    );

  return {
    id: curator.id,
    displayName: curator.displayName,
    bio: curator.bio,
    commissionBps: curator.commissionBps,
    consignmentCount,
    collections: sets.map((s) => {
      const mine = works.filter((w) => w.collectionId === s.id);
      const cover =
        mine.find((w) => w.artworkId === s.coverArtworkId && w.imageUrl)?.imageUrl ??
        mine.find((w) => w.imageUrl)?.imageUrl ??
        null;
      return {
        slug: s.slug,
        title: s.title,
        description: s.description,
        thesis: s.thesis,
        isFeatured: s.isFeatured,
        artworkCount: mine.length,
        coverImageUrl: cover,
      };
    }),
  };
}
