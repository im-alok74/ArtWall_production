import { deriveArtistLevel } from "@/features/policy/artist-level";

/**
 * Which works may sit behind the homepage hero, and in what order.
 *
 * Pure (no db, no `server-only`) so the rule is tested on its own and used in
 * two places: the hero read (hero-data.ts) and the Content Admin's feature
 * action, which refuses a pick that the hero would never show.
 *
 * The hero is the first picture anyone sees, so it is curated rather than
 * "whatever was uploaded last":
 *
 *   1. Works a Content Admin featured (Bible §24 Part 1, homepage_features,
 *      0134), most recently featured first.
 *   2. Only when none of those is showable: a safe set, which is every work
 *      that passes the same rule, newest first. Never the raw newest listings.
 *
 * A featured work still has to pass the rule on every read. Featuring is a
 * choice about which good work to show, not a way round the rule, so a pick
 * that is later blocked, unpublished or loses its image simply drops out.
 *
 * Artist verification here is a curation filter only. Bible §5: it says
 * nothing about whether the work itself is authentic or documented, and this
 * file must not be read as a trust signal.
 */

/** One row the hero might use. Field names follow the columns they come from. */
export interface HeroCandidate {
  id: string;
  imageUrl: string | null;
  createdAt: Date | string;
  /** homepage_features.featured_at; null when the work is not featured. */
  featuredAt: Date | string | null;
  isPublic: boolean;
  lifecycleStatus: string;
  status: string;
  /** A live artwork_blocks row exists (0092). */
  blocked: boolean;
  /** artist_profiles.published */
  artistPublished: boolean;
  /** user.identity_verified */
  artistIdentityVerified: boolean;
  /** user.artist_verification_status */
  artistVerificationStatus: string | null;
  /** artist_profiles.verification_status */
  artistEndorsementStatus: string | null;
  /** user.email, only to spot sample accounts. Never leaves the server. */
  artistEmail: string;
}

/**
 * Sample and test accounts: an address on a domain reserved for testing and
 * documentation (RFC 2606 / RFC 6761: .test, .example, .invalid, .localhost,
 * example.com/net/org). No real artist can receive mail there, and it is what
 * the demo seed (@artwall.test) and the test fixtures (@example.test) use.
 *
 * Written so the same source works as a JavaScript RegExp and as a Postgres
 * `~*` pattern, so the database can narrow by it and this file can check it.
 */
export const SAMPLE_EMAIL_PATTERN =
  "@([^@]+\\.)?((test|example|invalid|localhost)|example\\.(com|net|org))$";

const SAMPLE_EMAIL = new RegExp(SAMPLE_EMAIL_PATTERN, "i");

export function isSampleAccountEmail(email: string): boolean {
  return SAMPLE_EMAIL.test(email.trim());
}

/**
 * An image the hero can actually draw: an https address on a real host. A
 * blank, relative or plain-http value, or a placeholder on a reserved test
 * host (img.test, example.com), counts as no image.
 */
export function hasUsableImage(url: string | null | undefined): boolean {
  if (!url || !url.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.includes(".")) return false;
  return !isSampleAccountEmail(`@${parsed.hostname}`);
}

/** Why this work may not sit behind the hero, or null when it may. */
export function heroIneligibility(c: HeroCandidate): string | null {
  if (!c.isPublic || c.lifecycleStatus !== "published") return "The work is a draft or private.";
  if (c.status !== "available") return "The work is not an available listing.";
  if (c.blocked) return "The work is blocked.";
  if (!hasUsableImage(c.imageUrl)) return "The work has no usable image.";
  if (isSampleAccountEmail(c.artistEmail)) return "The artist is a sample or test account.";
  // At least A2 (Bible §4): identity checked and a published portfolio.
  const level = deriveArtistLevel({
    identityVerified: c.artistIdentityVerified,
    artistVerificationStatus: c.artistVerificationStatus,
    portfolioPublished: c.artistPublished,
    endorsementStatus: c.artistEndorsementStatus,
  });
  if (!level.identity || !level.portfolio) return "The artist is not verified.";
  return null;
}

export function isHeroEligible(c: HeroCandidate): boolean {
  return heroIneligibility(c) === null;
}

export interface HeroSelection {
  /** featured: admin picks; fallback: the safe set; none: nothing showable. */
  source: "featured" | "fallback" | "none";
  works: HeroCandidate[];
}

const time = (v: Date | string) => new Date(v).getTime();

/**
 * Up to `limit` works for the hero. Featured works win outright; the safe set
 * is only used when no featured work passes the rule. Two works with the same
 * picture count once, so two slides in a row never show the same image.
 */
export function selectHeroWorks(candidates: readonly HeroCandidate[], limit: number): HeroSelection {
  const eligible = candidates.filter(isHeroEligible);
  const featured = eligible
    .filter((c) => c.featuredAt != null)
    .sort((a, b) => time(b.featuredAt!) - time(a.featuredAt!) || a.id.localeCompare(b.id));
  const pool = featured.length > 0
    ? featured
    : [...eligible].sort((a, b) => time(b.createdAt) - time(a.createdAt) || a.id.localeCompare(b.id));

  const seen = new Set<string>();
  const works: HeroCandidate[] = [];
  for (const c of pool) {
    const key = c.imageUrl!.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    works.push(c);
    if (works.length >= limit) break;
  }
  if (works.length === 0) return { source: "none", works };
  return { source: featured.length > 0 ? "featured" : "fallback", works };
}
