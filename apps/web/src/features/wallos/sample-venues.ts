/**
 * Sample venues and buildings: rows the seed scripts write so a fresh
 * environment has something to look at.
 *
 * Every seeded row carries a fixed id prefix, and the purge paths match only
 * that prefix:
 *   - `demo_`  packages/db/scripts/seed-demo-venues.mjs (example cafés, hotels)
 *   - `show_`  apps/web/scripts/seed-virtual-wall.mjs (the showcase building)
 *   - `seed_`  apps/web/scripts/seed-demo.mjs (local demo stack)
 *
 * A public page must not pass these off as real venues that have signed up,
 * so /walls and /virtual mark them as samples. A venue created through the
 * Wall Manager gets a generated id from `newId()`, which never starts with
 * any of these, so real venues are shown exactly as before.
 */
export const SAMPLE_ID_PREFIXES = ["demo_", "show_", "seed_"] as const;

/** True when a venue or building id belongs to seeded sample data. */
export function isSampleVenueId(id: string | null | undefined): boolean {
  if (!id) return false;
  return SAMPLE_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/** The short label shown next to a sample venue or building. */
export const SAMPLE_VENUE_LABEL = "Sample venue";

/** One line under a list that holds at least one sample. */
export const SAMPLE_VENUE_NOTE =
  "Venues marked “Sample venue” are made-up examples that show how a listing looks. They are not real venues or partners.";
