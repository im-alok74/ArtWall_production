import "server-only";

import { and, desc, eq, ne, or, sql } from "drizzle-orm";

import type { MarketplaceItem } from "@/features/marketplace/actions";
import { notBlocked } from "@/features/marketplace/not-blocked";
import { sampleArtwork } from "@/features/marketplace/sample-filter";
import { db } from "@/lib/db/index";
import { artistProfiles, artworks } from "@/lib/db/schema";

/**
 * Up to six other works to show under an artwork: the same artist's first, then
 * the same category. Same visibility rule as discovery (public, available,
 * published artist, not blocked) and the same columns.
 */
export async function relatedArtworks(artworkId: string): Promise<MarketplaceItem[]> {
  const [current] = await db
    .select({ userId: artworks.userId, category: artworks.category })
    .from(artworks)
    .where(eq(artworks.id, artworkId));
  if (!current) return [];
  const sameArtist = eq(artworks.userId, current.userId);

  return db
    .select({
      id: artworks.id,
      title: artworks.title,
      imageUrl: artworks.imageUrl,
      medium: artworks.medium,
      dimensions: artworks.dimensions,
      year: artworks.year,
      pricePaise: artworks.pricePaise,
      category: artworks.category,
      artistName: artistProfiles.displayName,
      artistHandle: artistProfiles.handle,
      exhibitionStatus: artworks.exhibitionStatus,
      isSample: sampleArtwork,
    })
    .from(artworks)
    .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
    .where(
      and(
        ne(artworks.id, artworkId),
        eq(artworks.isPublic, true),
        eq(artworks.status, "available"),
        eq(artistProfiles.published, true),
        notBlocked,
        current.category ? or(sameArtist, eq(artworks.category, current.category)) : sameArtist
      )
    )
    .orderBy(sql`(${sameArtist}) desc`, desc(artworks.createdAt), desc(artworks.id))
    .limit(6);
}
