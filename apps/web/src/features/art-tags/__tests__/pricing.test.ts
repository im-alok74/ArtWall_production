import { describe, expect, it } from "vitest";

import { bulkDiscountBps, MAX_QUOTE_QUANTITY, quoteTags, TAG_PRODUCTS } from "@/features/art-tags/pricing";

describe("ArtTag prices (Bible §9, §13)", () => {
  it("uses the Bible's list prices, in paise", () => {
    expect(TAG_PRODUCTS.art_qr.unitPaise).toBe(49_00);
    expect(TAG_PRODUCTS.art_tag.unitPaise).toBe(150_00);
    expect(TAG_PRODUCTS.frame_lite.unitPaise).toBe(350_00);
    expect(TAG_PRODUCTS.frame_pro.unitPaise).toBe(2_000_00);
    expect(TAG_PRODUCTS.frame_venue.unitPaise).toBe(8_000_00);
  });

  it("gives 10% off from 10 and 20% off from 50, nothing below 10", () => {
    expect(bulkDiscountBps(1)).toBe(0);
    expect(bulkDiscountBps(9)).toBe(0);
    expect(bulkDiscountBps(10)).toBe(1_000);
    expect(bulkDiscountBps(49)).toBe(1_000);
    expect(bulkDiscountBps(50)).toBe(2_000);
    expect(bulkDiscountBps(500)).toBe(2_000);
  });

  it("quotes a small order at list price", () => {
    expect(quoteTags("art_qr", 3)).toEqual({
      product: "art_qr",
      quantity: 3,
      unitPaise: 4_900,
      subtotalPaise: 14_700,
      discountBps: 0,
      discountPaise: 0,
      totalPaise: 14_700,
    });
  });

  it("applies the bulk tiers to the subtotal", () => {
    // 10 ArtTags: ₹1,500 less 10% = ₹1,350.
    expect(quoteTags("art_tag", 10)).toMatchObject({ subtotalPaise: 150_000, discountPaise: 15_000, totalPaise: 135_000 });
    // 50 ArtQR: ₹2,450 less 20% = ₹1,960.
    expect(quoteTags("art_qr", 50)).toMatchObject({ subtotalPaise: 245_000, discountPaise: 49_000, totalPaise: 196_000 });
    // 12 Venue frames: ₹96,000 less 10%.
    expect(quoteTags("frame_venue", 12)).toMatchObject({ subtotalPaise: 9_600_000, totalPaise: 8_640_000 });
  });

  it("always adds up and stays in whole paise", () => {
    for (const product of Object.keys(TAG_PRODUCTS) as (keyof typeof TAG_PRODUCTS)[]) {
      for (const quantity of [1, 9, 10, 11, 49, 50, 51, 333, MAX_QUOTE_QUANTITY]) {
        const q = quoteTags(product, quantity);
        expect(q.subtotalPaise - q.discountPaise).toBe(q.totalPaise);
        for (const v of [q.subtotalPaise, q.discountPaise, q.totalPaise]) expect(Number.isSafeInteger(v)).toBe(true);
      }
    }
  });

  it("refuses a zero, fractional, oversize or unknown order", () => {
    expect(() => quoteTags("art_qr", 0)).toThrow(RangeError);
    expect(() => quoteTags("art_qr", 2.5)).toThrow(RangeError);
    expect(() => quoteTags("art_qr", MAX_QUOTE_QUANTITY + 1)).toThrow(RangeError);
    expect(() => quoteTags("gold_frame" as never, 1)).toThrow(RangeError);
  });
});
