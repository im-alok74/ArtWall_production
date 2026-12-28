import { describe, expect, it } from "vitest";

import { checkoutTotals, groupBySeller } from "@/features/orders/money";
import { shippingLine } from "@/features/orders/shipping-line";
import { formatINR } from "@/features/physical-wall/money";

const SPLIT = { platformBps: 500, artistBps: 8100, curatorBps: 1000, venueBps: 0 };

describe("shippingLine", () => {
  it("shows the flat shipping charge next to an asking price", () => {
    expect(shippingLine(1_500_000, 25_000)).toBe(`+ ${formatINR(25_000)} shipping`);
    expect(shippingLine(1_500_000, 25_000)).toMatch(/^\+ ₹250 shipping$/);
    expect(shippingLine(50_000, 12_550)).toMatch(/^\+ ₹125\.50 shipping$/);
  });

  it("shows the amount checkout then adds for a one-work order", () => {
    const shipping = 25_000;
    const price = 1_500_000;
    const groups = groupBySeller([{ artworkId: "a", sellerId: "s", unitPricePaise: price, curatorUserId: null }], SPLIT, shipping);
    const totals = checkoutTotals(groups);
    expect(totals.totalPaise - price).toBe(shipping);
    expect(shippingLine(price, shipping)).toBe(`+ ${formatINR(totals.shippingPaise)} shipping`);
  });

  it("shows nothing when shipping is free", () => {
    expect(shippingLine(1_500_000, 0)).toBeNull();
  });

  it("shows nothing without an asking price or a readable setting", () => {
    expect(shippingLine(null, 25_000)).toBeNull();
    expect(shippingLine(undefined, 25_000)).toBeNull();
    expect(shippingLine(0, 25_000)).toBeNull();
    expect(shippingLine(1_500_000, null)).toBeNull();
    expect(shippingLine(1_500_000, -100)).toBeNull();
    expect(shippingLine(1_500_000, 10.5)).toBeNull();
  });
});
