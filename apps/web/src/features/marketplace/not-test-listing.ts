import { eq } from "drizzle-orm";

import { artworks } from "@/lib/db/schema";

/**
 * A work that is not an admin test listing (0139). Every public listing read
 * applies this (discovery, search, sitemap, homepage, related works, public
 * collections, profiles), so a ₹1 test work is never shown to visitors.
 *
 * Deliberately NOT applied to the artwork's own page or to the cart and
 * checkout: the point of a test listing is that the team can open it by its
 * direct link and buy it.
 */
export const notTestListing = eq(artworks.isTestListing, false);
