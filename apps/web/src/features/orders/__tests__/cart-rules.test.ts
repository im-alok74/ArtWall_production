import { describe, expect, it } from "vitest";

import { classifyCartRow, primarySaleDecision, type CartRow } from "@/features/orders/cart-rules";
import { addressSchema, normalisePhone } from "@/features/orders/address";

const ok: NonNullable<CartRow["artwork"]> = { sellerId: "seller", status: "available", isPublic: true, sellerPublished: true, pricePaise: 500_000, sellerIdentityVerified: true, sellerIsSample: false };
const row = (patch: Partial<NonNullable<CartRow["artwork"]>> | null): CartRow => ({
  artworkId: "art_1",
  artwork: patch === null ? null : { ...ok, ...patch },
});

describe("cart staleness (classifyCartRow)", () => {
  it("a normal available work is buyable", () => {
    expect(classifyCartRow(row({}), "buyer")).toBeNull();
  });

  it("flags each way a work can go stale", () => {
    expect(classifyCartRow(row(null), "buyer")).toBe("missing");
    expect(classifyCartRow(row({ status: "sold" }), "buyer")).toBe("sold");
    expect(classifyCartRow(row({ status: "reserved" }), "buyer")).toBe("reserved");
    expect(classifyCartRow(row({ status: "archived" }), "buyer")).toBe("unavailable");
    expect(classifyCartRow(row({ isPublic: false }), "buyer")).toBe("unpublished");
    expect(classifyCartRow(row({ sellerPublished: false }), "buyer")).toBe("seller_unpublished");
    expect(classifyCartRow(row({ pricePaise: null }), "buyer")).toBe("unpriced");
    expect(classifyCartRow(row({ pricePaise: 0 }), "buyer")).toBe("unpriced");
    expect(classifyCartRow(row({ exhibitionLocked: true }), "buyer")).toBe("on_exhibition");
  });

  it("you cannot buy your own work", () => {
    expect(classifyCartRow(row({ sellerId: "me" }), "me")).toBe("own_work");
  });

  it("sold wins over other problems (the most useful message first)", () => {
    expect(classifyCartRow(row({ status: "sold", isPublic: false }), "buyer")).toBe("sold");
  });

  // Bible §2 matrix, first row: an unverified artist cannot sell primary.
  it("refuses a work whose artist is not identity verified", () => {
    expect(classifyCartRow(row({ sellerIdentityVerified: false }), "buyer")).toBe("seller_unverified");
    // A sold or blocked work still says so first.
    expect(classifyCartRow(row({ sellerIdentityVerified: false, status: "sold" }), "buyer")).toBe("sold");
    expect(classifyCartRow(row({ sellerIdentityVerified: false, blocked: true }), "buyer")).toBe("blocked");
  });

  // A showcase sample (features/marketplace/sample-accounts.ts) is never for
  // sale, even when the seed marked its artist verified and priced the work.
  it("refuses a sample work before any other reason", () => {
    expect(classifyCartRow(row({ sellerIsSample: true }), "buyer")).toBe("sample");
    expect(classifyCartRow(row({ sellerIsSample: true, status: "sold" }), "buyer")).toBe("sample");
    expect(classifyCartRow(row({ sellerIsSample: true, blocked: true }), "buyer")).toBe("sample");
    expect(primarySaleDecision({ ...ok, sellerIsSample: true })).toEqual({ allow: false, reasons: ["SAMPLE_ACCOUNT"] });
  });

  it("is decided by the PolicyEngine's canPrimarySell gate", () => {
    expect(primarySaleDecision(ok)).toEqual({ allow: true, reasons: [] });
    expect(primarySaleDecision({ ...ok, sellerIdentityVerified: false, pricePaise: null, status: "reserved" }).reasons).toEqual([
      "IDENTITY_NOT_VERIFIED",
      "NOT_AVAILABLE",
      "NO_PRICE",
    ]);
    expect(primarySaleDecision({ ...ok, blocked: true, isPublic: false }).reasons).toEqual(["ARTWORK_BLOCKED", "ARTWORK_NOT_PUBLISHED"]);
    // A fractional or unsafe price is no price.
    expect(primarySaleDecision({ ...ok, pricePaise: 10.5 }).reasons).toEqual(["NO_PRICE"]);
  });

  it("every engine refusal maps to a cart issue, so no gated line slips through", () => {
    const refusals: Partial<NonNullable<CartRow["artwork"]>>[] = [
      { blocked: true },
      { isPublic: false },
      { sellerIdentityVerified: false },
      { status: "draft" },
      { pricePaise: -1 },
      { sellerIsSample: true },
    ];
    for (const patch of refusals) {
      expect(primarySaleDecision({ ...ok, ...patch }).allow).toBe(false);
      expect(classifyCartRow(row(patch), "buyer")).not.toBeNull();
    }
  });
});

describe("shipping address", () => {
  const good = { name: "Asha Rao", phone: "+91 98765 43210", line1: "12 MG Road", city: "Jaipur", state: "Rajasthan", pincode: "302001" };

  it("accepts a valid Indian address", () => {
    expect(addressSchema.safeParse({ ...good, phone: "9876543210" }).success).toBe(true);
  });

  it("rejects a bad PIN code and a bad mobile number", () => {
    expect(addressSchema.safeParse({ ...good, phone: "9876543210", pincode: "12345" }).success).toBe(false);
    expect(addressSchema.safeParse({ ...good, phone: "12345" }).success).toBe(false);
  });

  it("normalises phone numbers to the last ten digits", () => {
    expect(normalisePhone("+91 98765-43210")).toBe("9876543210");
  });
});
