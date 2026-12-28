import { describe, expect, it } from "vitest";

import {
  artworkPriceRangeMessage,
  isArtworkPriceInRange,
  MAX_ARTWORK_PRICE_PAISE,
  MIN_ARTWORK_PRICE_PAISE,
  MIN_TEST_LISTING_PRICE_PAISE,
  minArtworkPricePaise,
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

describe("test listing price floor (0139)", () => {
  it("drops the floor to ₹1 only while the flag is on", () => {
    expect(MIN_TEST_LISTING_PRICE_PAISE).toBe(100);
    expect(minArtworkPricePaise()).toBe(MIN_ARTWORK_PRICE_PAISE);
    expect(minArtworkPricePaise(true)).toBe(100);
    expect(isArtworkPriceInRange(100)).toBe(false);
    expect(isArtworkPriceInRange(100, true)).toBe(true);
    expect(isArtworkPriceInRange(99, true)).toBe(false);
  });

  it("keeps the ₹50,00,000 ceiling and whole paise for a test listing", () => {
    expect(isArtworkPriceInRange(MAX_ARTWORK_PRICE_PAISE, true)).toBe(true);
    expect(isArtworkPriceInRange(MAX_ARTWORK_PRICE_PAISE + 1, true)).toBe(false);
    expect(isArtworkPriceInRange(150.5, true)).toBe(false);
  });

  it("names the floor that applies", () => {
    expect(artworkPriceRangeMessage()).toMatch(/₹500/);
    expect(artworkPriceRangeMessage(true)).toMatch(/₹1 and/);
  });
});
