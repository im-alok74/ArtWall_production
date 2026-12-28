/**
 * Bible §A4: an artwork's asking price is between ₹500 and ₹50,00,000,
 * stored as integer paise. A blank price ("price on request") is still
 * allowed and is checked elsewhere; these bounds apply to a typed price.
 *
 * The one exception is a test listing (artworks.is_test_listing, 0139): a
 * work a finance or super admin has flagged so the team can run a real
 * purchase end to end for ₹1. While that flag is on the floor is ₹1; the
 * ceiling never changes. Only an admin can set or clear the flag, so an
 * artist cannot use this to list a normal work under ₹500.
 */
export const MIN_ARTWORK_PRICE_PAISE = 500_00;
export const MIN_TEST_LISTING_PRICE_PAISE = 1_00;
export const MAX_ARTWORK_PRICE_PAISE = 50_00_000_00;

export const ARTWORK_PRICE_RANGE_MESSAGE = "Enter a price between ₹500 and ₹50,00,000.";
export const TEST_LISTING_PRICE_RANGE_MESSAGE = "Enter a price between ₹1 and ₹50,00,000.";

/** The lowest price this work may carry, in paise. */
export function minArtworkPricePaise(isTestListing = false): number {
  return isTestListing ? MIN_TEST_LISTING_PRICE_PAISE : MIN_ARTWORK_PRICE_PAISE;
}

export function artworkPriceRangeMessage(isTestListing = false): string {
  return isTestListing ? TEST_LISTING_PRICE_RANGE_MESSAGE : ARTWORK_PRICE_RANGE_MESSAGE;
}

export function isArtworkPriceInRange(paise: number, isTestListing = false): boolean {
  return Number.isInteger(paise) && paise >= minArtworkPricePaise(isTestListing) && paise <= MAX_ARTWORK_PRICE_PAISE;
}
