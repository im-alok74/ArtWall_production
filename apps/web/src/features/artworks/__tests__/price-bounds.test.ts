import { describe, expect, it } from "vitest";

import {
  isArtworkPriceInRange,
  MAX_ARTWORK_PRICE_PAISE,
  MIN_ARTWORK_PRICE_PAISE,
} from "@/features/artworks/price-bounds";

describe("artwork price bounds (Bible §A4)", () => {
  it("accepts ₹500 and ₹50,00,000 exactly", () => {
    expect(isArtworkPriceInRange(MIN_ARTWORK_PRICE_PAISE)).toBe(true);
    expect(isArtworkPriceInRange(MAX_ARTWORK_PRICE_PAISE)).toBe(true);
    expect(MIN_ARTWORK_PRICE_PAISE).toBe(50_000);
    expect(MAX_ARTWORK_PRICE_PAISE).toBe(500_000_000);
  });

  it("refuses ₹499.99, ₹0 and anything above ₹50 lakh", () => {
    expect(isArtworkPriceInRange(49_999)).toBe(false);
    expect(isArtworkPriceInRange(0)).toBe(false);
    expect(isArtworkPriceInRange(MAX_ARTWORK_PRICE_PAISE + 1)).toBe(false);
  });

  it("refuses fractions of a paisa", () => {
    expect(isArtworkPriceInRange(60_000.5)).toBe(false);
  });
});
