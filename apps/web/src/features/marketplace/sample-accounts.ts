/**
 * Sample (showcase) artists and their works.
 *
 * `scripts/seed-showcase.mjs` loads about a hundred demonstration artists so a
 * new visitor sees a real catalogue instead of an empty page. They are not
 * real people: nobody passed an identity check, nobody can ship a parcel and
 * nobody can be paid. So, wherever they appear:
 *
 *  - their works are never for sale (Buy Now, cart, checkout and offers all
 *    refuse them, through the PolicyEngine's SAMPLE_ACCOUNT reason; Bible
 *    rules 41-42, the central gate decides and the backend enforces it);
 *  - the artist is never shown as identity verified, whatever the seed wrote
 *    into `user.identity_verified` (Bible §3/§4: the A1 rung means a real
 *    document check happened);
 *  - listings keep them, marked as samples, because showing them is the
 *    reason they exist. A Super Admin removes them all from
 *    /physical-wall/admin/showcase once enough real artists have joined.
 *
 * No new column marks them. The seed already writes two markers that a real
 * account cannot carry, and both are read here:
 *
 *  - every showcase artwork id starts with `show_` (an artwork made in the
 *    app gets a random UUID, which never does);
 *  - every showcase account's email ends in `@showcase.artwall.test`, a
 *    reserved `.test` domain that cannot receive mail, so no real person can
 *    confirm an address there.
 *
 * Getting either wrong in the unsafe direction would put a fake artist's work
 * on sale, so both are checked and either one is enough. A false positive only
 * makes a work not for sale, which is the safe side.
 *
 * The values must match the seed script; a unit test reads the script and
 * fails if they drift. Pure, with no imports, so client components and unit
 * tests can use it; the Drizzle filter lives in ./sample-filter.ts.
 */

/** Id prefix on every showcase artwork. Matches SHOWCASE_PREFIX in the seed. */
export const SAMPLE_ARTWORK_ID_PREFIX = "show_";

/** Email domain of every showcase account. Matches the seed's artist emails. */
export const SAMPLE_EMAIL_DOMAIN = "@showcase.artwall.test";

/** Shown wherever a sample work would otherwise offer a purchase. */
export const SAMPLE_WORK_MESSAGE =
  "This is a sample work that shows how ArtWall looks. It is not for sale.";

/** Short label for cards and the profile header. */
export const SAMPLE_LABEL = "Sample";

export function isSampleEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith(SAMPLE_EMAIL_DOMAIN);
}

export function isSampleArtworkId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(SAMPLE_ARTWORK_ID_PREFIX);
}

/**
 * The artist's identity as a public page may show it: a sample account is
 * never identity verified, even if its row says so.
 */
export interface IdentityFacts {
  identityVerified: boolean;
  artistVerificationStatus: string | null;
}

export function publicIdentity(identity: IdentityFacts, isSample: boolean): IdentityFacts {
  if (!isSample) return identity;
  return { ...identity, identityVerified: false, artistVerificationStatus: "unverified" };
}

// LIKE patterns. `_` is a LIKE wildcard, so the id prefix escapes it with the
// default escape character (a backslash).
export const SAMPLE_ID_LIKE = "show\\_%";
export const SAMPLE_EMAIL_LIKE = `%${SAMPLE_EMAIL_DOMAIN}`;

/** SQL: the user row aliased `alias` is a sample account. */
export const sampleUserSql = (alias: string) => `(lower(${alias}.email) like '${SAMPLE_EMAIL_LIKE}')`;

/**
 * SQL form for an artworks row aliased `a` (the raw queries in the cart and
 * checkout): the work is a sample, or its seller is a sample account.
 */
export const SAMPLE_ARTWORK_SQL = `(a.id like '${SAMPLE_ID_LIKE}'
  or exists (select 1 from "user" sa where sa.id = a."userId" and ${sampleUserSql("sa")}))`;
