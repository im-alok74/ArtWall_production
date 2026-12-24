import { describe, expect, it } from "vitest";

import { qrDestination } from "@/features/physical-wall/qr-destination";

describe("qrDestination (C06, Bible §33)", () => {
  it("sends a slot code to the slot's public page, never to an artwork (Rule 22)", () => {
    expect(qrDestination("slot", "slot_abc", "tok")).toBe("/wall/slot_abc");
  });

  it("sends an artwork code to the artwork's wall card", () => {
    expect(qrDestination("artwork", "art_1", "tok")).toBe("/physical-wall/a/art_1");
  });

  it("sends every coupon kind to the staff perk screen, keyed by the token", () => {
    for (const kind of ["visitor", "artist", "booking"]) {
      expect(qrDestination(kind, "x", "tok_9")).toBe("/physical-wall/ops/perk/tok_9");
    }
  });

  it("has nowhere to send an unknown subject", () => {
    expect(qrDestination("exhibition", "x", "tok")).toBeNull();
  });
});
