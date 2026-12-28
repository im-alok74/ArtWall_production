import "server-only";

import { and, asc, desc, eq, isNotNull, or, sql, type SQL } from "drizzle-orm";

import { selectHeroWorks, SAMPLE_EMAIL_PATTERN, type HeroCandidate } from "@/features/home/hero-selection";
import { notBlocked } from "@/features/marketplace/not-blocked";
import { db } from "@/lib/db/index";
import { artistProfiles, artworks, homepageFeatures, user } from "@/lib/db/schema";

/**
 * The homepage hero's read. The rule is hero-selection.ts; this file only
 * fetches the rows it judges.
 */

/** Over-fetch: the database narrows, the rule in hero-selection.ts decides. */
const SLACK = 4;

/** Rows in the shape the rule takes, for any `where`. Shared with the feature action. */
export async function heroCandidates(where: SQL | undefined, limit: number): Promise<HeroCandidate[]> {
  return await db
    .select({
      id: artworks.id,
      imageUrl: artworks.imageUrl,
      createdAt: artworks.createdAt,
      featuredAt: homepageFeatures.featuredAt,
      isPublic: artworks.isPublic,
      lifecycleStatus: artworks.lifecycleStatus,
      status: artworks.status,
      blocked: sql<boolean>`not (${notBlocked})`,
      artistPublished: artistProfiles.published,
      artistIdentityVerified: user.identityVerified,
      artistVerificationStatus: user.artistVerificationStatus,
      artistEndorsementStatus: artistProfiles.verificationStatus,
      artistEmail: user.email,
    })
    .from(artworks)
    .innerJoin(artistProfiles, eq(artworks.userId, artistProfiles.userId))
    .innerJoin(user, eq(artworks.userId, user.id))
    .leftJoin(homepageFeatures, eq(homepageFeatures.artworkId, artworks.id))
    .where(where)
    // Featured first (newest pick first), then the safe set newest first.
    .orderBy(sql`${homepageFeatures.featuredAt} desc nulls last`, desc(artworks.createdAt), asc(artworks.id))
    .limit(limit);
}

/**
 * The works behind the hero, as image addresses in slide order. Empty when
 * nothing passes the rule; the hero then shows its plain dark panel, which is
 * the safe direction.
 */
export async function loadHeroWorks(limit = 4): Promise<{ id: string; imageUrl: string }[]> {
  try {
    const rows = await heroCandidates(
      and(
        eq(artworks.isPublic, true),
        eq(artworks.lifecycleStatus, "published"),
        eq(artworks.status, "available"),
        eq(artistProfiles.published, true),
        isNotNull(artworks.imageUrl),
        notBlocked,
        or(eq(user.identityVerified, true), eq(user.artistVerificationStatus, "approved")),
        sql`${user.email} !~* ${SAMPLE_EMAIL_PATTERN}`
      ),
      limit * SLACK
    );
    return selectHeroWorks(rows, limit).works.map((w) => ({ id: w.id, imageUrl: w.imageUrl!.trim() }));
  } catch (error) {
    console.error("[home] hero works unavailable", error);
    return [];
  }
}
