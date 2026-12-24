/**
 * City slugs for /artists/[city] (Bible §8 `/artists/:city`).
 *
 * artist_profiles.location is free text ("Jaipur, Rajasthan", "jaipur",
 * "Bangalore"). The city is the part before the first comma, lowercased, with
 * every run of other characters turned into one hyphen. `citySlugSql` in
 * artist-profiles.ts is the same rule in SQL; the two must stay in step, and
 * the tests pin this side.
 *
 * A few cities are written under an old and a new name. Both land on one
 * page, under the current name, so the listing is not split in two.
 */

const ALIASES: Record<string, string> = {
  bangalore: "bengaluru",
  bombay: "mumbai",
  calcutta: "kolkata",
  madras: "chennai",
  gurgaon: "gurugram",
  "new-delhi": "delhi",
  poona: "pune",
  baroda: "vadodara",
  trivandrum: "thiruvananthapuram",
  cochin: "kochi",
  benares: "varanasi",
  banaras: "varanasi",
  mysore: "mysuru",
  pondicherry: "puducherry",
};

const MAX_SLUG = 80;

/** The slug of a free-text location, before aliasing: "Jaipur, Rajasthan" -> "jaipur". */
export function citySlugOf(location: string | null | undefined): string {
  if (!location) return "";
  return location
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The one slug a city's page lives at, from a URL segment or a location. Null when there is no city in it. */
export function canonicalCitySlug(raw: string): string | null {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const slug = citySlugOf(value);
  if (!slug || slug.length > MAX_SLUG) return null;
  return ALIASES[slug] ?? slug;
}

/** Every stored slug that belongs on the canonical city's page (itself and its old names). */
export function citySlugVariants(canonical: string): string[] {
  return [canonical, ...Object.keys(ALIASES).filter((alias) => ALIASES[alias] === canonical)];
}

/** "new-delhi" -> "New Delhi". Used for headings, from the canonical slug, so it reads the same for everyone. */
export function cityName(canonical: string): string {
  return canonical
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export const cityPath = (canonical: string) => `/artists/${canonical}`;
