/**
 * Bible §A4: an artwork's asking price is between ₹500 and ₹50,00,000,
 * stored as integer paise. A blank price ("price on request") is still
 * allowed and is checked elsewhere; these bounds apply to a typed price.
 */
export const MIN_ARTWORK_PRICE_PAISE = 500_00;
export const MAX_ARTWORK_PRICE_PAISE = 50_00_000_00;

export const ARTWORK_PRICE_RANGE_MESSAGE = "Enter a price between ₹500 and ₹50,00,000.";

export function isArtworkPriceInRange(paise: number): boolean {
  return Number.isInteger(paise) && paise >= MIN_ARTWORK_PRICE_PAISE && paise <= MAX_ARTWORK_PRICE_PAISE;
}
