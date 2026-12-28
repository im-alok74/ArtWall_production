import { sql } from "drizzle-orm";

import { SAMPLE_EMAIL_LIKE, SAMPLE_ID_LIKE } from "@/features/marketplace/sample-accounts";

/**
 * Drizzle form of SAMPLE_ARTWORK_SQL (features/marketplace/sample-accounts.ts):
 * the work is a showcase sample, or its seller is a sample account. Written
 * against the `"artworks"` table name, as `notBlocked` is, so it drops into
 * any catalogue read that selects from artworks.
 */
export const sampleArtwork = sql<boolean>`("artworks"."id" like ${SAMPLE_ID_LIKE}
  or exists (select 1 from "user" sa where sa.id = "artworks"."userId" and lower(sa.email) like ${SAMPLE_EMAIL_LIKE}))`;
