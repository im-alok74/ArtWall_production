import { describe, expect, it } from "vitest";

import { awaitingPayment, buyerOfferLabel, openBuyerOffers } from "@/features/orders/buyer-dashboard";

const now = new Date("2032-05-10T12:00:00Z");
const later = new Date("2032-05-17T12:00:00Z");
const earlier = new Date("2032-05-01T12:00:00Z");

const thread = (over: Partial<Parameters<typeof buyerOfferLabel>[0]> & { id: string }) => ({
  viewerSide: "buyer" as "buyer" | "seller" | null,
  status: "pending",
  expiresAt: later,
  payState: "none",
  viewerCanRespond: false,
  ...over,
});

describe("buyer dashboard", () => {
  it("keeps the buyer's live offers and accepted ones still payable", () => {
    const threads = [
      thread({ id: "live" }),
      thread({ id: "expired", expiresAt: earlier }),
      thread({ id: "mine-as-seller", viewerSide: "seller" }),
      thread({ id: "payable", status: "accepted", payState: "pay" }),
      thread({ id: "paid", status: "accepted", payState: "used" }),
      thread({ id: "too-late", status: "accepted", payState: "expired" }),
      thread({ id: "declined", status: "declined" }),
    ];
    expect(openBuyerOffers(threads, now).map((t) => t.id)).toEqual(["live", "payable"]);
  });

  it("says what each open offer is waiting on", () => {
    expect(buyerOfferLabel(thread({ id: "a" }))).toBe("Waiting for the artist");
    expect(buyerOfferLabel(thread({ id: "b", viewerCanRespond: true }))).toBe("Counter offer waiting for you");
    expect(buyerOfferLabel(thread({ id: "c", status: "accepted", payState: "pay" }))).toBe("Accepted, ready to pay");
  });

  it("finds orders still waiting for payment", () => {
    const orders = [{ id: 1, status: "paid" }, { id: 2, status: "pending_payment" }, { id: 3, status: "expired" }];
    expect(awaitingPayment(orders).map((o) => o.id)).toEqual([2]);
  });
});
