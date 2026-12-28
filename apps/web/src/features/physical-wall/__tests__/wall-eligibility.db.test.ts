import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import {
  makeArtwork,
  makeBooking,
  makeSlots,
  makeUser,
  makeWallReadyArtwork,
  purgeTestData,
  q,
} from "@/test/fixtures";

const grid = vi.hoisted(() => ({ id: "" }));
vi.mock("@/features/physical-wall/data/wall", async (orig) => ({
  ...(await orig<object>()),
  getActiveGrid: vi.fn(async () => ({ id: grid.id, name: "test", rowCount: 1, colCount: 20, isTemplate: false, active: true, version: 1 })),
  getOccupancyPct: vi.fn(async () => 0),
}));

// Razorpay is switched on and its order call is a spy: a refused start must
// never reach it.
const rp = vi.hoisted(() => ({ orders: 0 }));
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  isRazorpayConfigured: vi.fn(() => true),
  createOrder: vi.fn(async (bookingId: string, amount: number) => {
    rp.orders += 1;
    return { id: `order_${bookingId}`, amount, currency: "INR", status: "created" };
  }),
}));

import { attachArtwork, checkWallArtwork, reserveBooking } from "@/features/physical-wall/actions/booking";
import { startPayment } from "@/features/physical-wall/actions/payment";

/**
 * §119 / rules 17, 18, 19, 41: the wall's exhibition gate runs when a work is
 * attached and again before payment, not only at the counter. Reported on
 * 2026-12-28: an artist attached a P0, already sold work, signed, paid
 * Rs 1,180 and booked an install window before staff saw the refusal.
 */

afterAll(purgeTestData);
beforeEach(() => {
  rp.orders = 0;
});

const idle = { status: "idle" } as never;
const CODE = /[A-Z]+_[A-Z_]+/;

async function setup(n: number) {
  const slots = await makeSlots(n);
  grid.id = (await q<{ grid_id: string }>(`select grid_id from pw_slots where id = $1`, [slots[0]]))[0].grid_id;
  const artist = await makeUser();
  actAs(artist);
  return { slots, artist };
}

function reserveForm(slotIds: string[], art: Record<string, string> = {}) {
  const f = new FormData();
  for (const s of slotIds) f.append("slotIds", s);
  f.set("durationDays", "7");
  f.set("startDate", "2031-11-01");
  for (const [slot, a] of Object.entries(art)) f.set(`artwork_${slot}`, a);
  return f;
}

const message = (r: unknown) => (r as { message: string }).message;

describe("wall eligibility at booking time (§119)", () => {
  it("picking an unanchored work says why in plain words and how to fix it", async () => {
    const { artist } = await setup(1);
    const art = await makeArtwork(artist.id, { title: "Unanchored canvas" });

    const r = await checkWallArtwork(art);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.eligible).toBe(false);
    expect(r.data.message).toMatch(/"Unanchored canvas" can't go on the wall yet\./);
    expect(r.data.message).toMatch(/Anchor its certificate in Studio > Certificates\./);
    expect(r.data.message).not.toMatch(CODE);
  });

  it("a wall-ready work passes, and a sold one is refused", async () => {
    const { artist } = await setup(1);
    const ready = await makeWallReadyArtwork(artist.id);
    const sold = await makeWallReadyArtwork(artist.id, { title: "Sold piece" });
    await q(`update artworks set status = 'sold' where id = $1`, [sold]);

    expect(await checkWallArtwork(ready)).toEqual({ ok: true, data: { eligible: true, message: null } });
    const r = await checkWallArtwork(sold);
    expect(r.ok && r.data.eligible).toBe(false);
    expect(r.ok && r.data.message).toMatch(/sold or reserved/);
  });

  it("does not answer for someone else's work", async () => {
    await setup(1);
    const theirs = await makeArtwork((await makeUser()).id);
    expect(await checkWallArtwork(theirs)).toEqual({ ok: false, error: "That artwork is not yours to place." });
  });

  it("Sign and hold with an ineligible or sold work is refused and holds nothing", async () => {
    const { slots, artist } = await setup(2);
    const p0 = await makeArtwork(artist.id, { title: "No certificate" });
    const sold = await makeWallReadyArtwork(artist.id, { title: "Already sold" });
    await q(`update artworks set status = 'sold' where id = $1`, [sold]);

    const refused = await reserveBooking(idle, reserveForm([slots[0]], { [slots[0]]: p0 }));
    expect(refused.status).toBe("error");
    expect(message(refused)).toMatch(/"No certificate" can't go on the wall yet\./);
    expect(message(refused)).toMatch(/Studio > Certificates/);
    expect(message(refused)).not.toMatch(CODE);

    const soldRefused = await reserveBooking(idle, reserveForm([slots[1]], { [slots[1]]: sold }));
    expect(soldRefused.status).toBe("error");
    expect(message(soldRefused)).toMatch(/"Already sold" can't go on the wall yet\./);

    expect(await q(`select 1 from pw_booking_slots where slot_id = any($1::text[])`, [slots])).toHaveLength(0);
    expect(await q(`select state from pw_slots where id = any($1::text[])`, [slots])).toEqual([
      { state: "available" },
      { state: "available" },
    ]);
    // The refusal is on the policy log, with its codes.
    const logged = await q<{ allowed: boolean; reasons: string[] }>(
      `select allowed, reasons from policy_decisions where gate = 'canExhibit' and subject_id = $1`,
      [p0]
    );
    expect(logged[0]?.allowed).toBe(false);
    expect(logged[0]?.reasons).toContain("BLOCKCHAIN_NOT_ANCHORED");
  });

  it("an eligible work and Decide later both go through", async () => {
    const { slots, artist } = await setup(2);
    const ready = await makeWallReadyArtwork(artist.id);

    expect((await reserveBooking(idle, reserveForm([slots[0]], { [slots[0]]: ready }))).status).toBe("ok");
    expect((await reserveBooking(idle, reserveForm([slots[1]]))).status).toBe("ok");
  });

  it("attaching an ineligible work to an existing booking is refused", async () => {
    const { slots, artist } = await setup(1);
    const p0 = await makeArtwork(artist.id);
    const bk = await makeBooking(artist.id, slots, { status: "held" });
    const f = new FormData();
    f.set("bookingId", bk);
    f.set("artworkId", p0);
    f.set("slotId", slots[0]);

    const r = await attachArtwork(idle, f);
    expect(r.status).toBe("error");
    expect(message(r)).toMatch(/can't go on the wall yet/);
    const [row] = await q<{ artwork_id: string | null }>(`select artwork_id from pw_booking_slots where booking_id = $1`, [bk]);
    expect(row.artwork_id).toBeNull();
  });
});

describe("wall eligibility before payment (§119)", () => {
  it("starting payment with an ineligible attached work is refused and nothing is charged", async () => {
    const { slots, artist } = await setup(1);
    const p0 = await makeArtwork(artist.id, { title: "Held but unanchored" });
    // Attached before the gate existed (or eligible then): the hold is still open.
    const bk = await makeBooking(artist.id, slots, { status: "held" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, p0]);

    const f = new FormData();
    f.set("bookingId", bk);
    const r = await startPayment(idle, f);

    expect(r.status).toBe("error");
    expect(message(r)).toMatch(/"Held but unanchored" can't go on the wall yet\./);
    expect(message(r)).not.toMatch(CODE);
    expect(rp.orders).toBe(0);
    expect(await q(`select 1 from pw_payments where booking_id = $1`, [bk])).toHaveLength(0);
    expect(await q(`select status from pw_bookings where id = $1`, [bk])).toEqual([{ status: "held" }]);
  });

  it("an eligible work, or none yet, gets an order", async () => {
    const { slots, artist } = await setup(2);
    const ready = await makeWallReadyArtwork(artist.id);
    const withWork = await makeBooking(artist.id, [slots[0]], { status: "held" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [withWork, ready]);
    const decideLater = await makeBooking(artist.id, [slots[1]], { status: "held" });

    for (const bk of [withWork, decideLater]) {
      const f = new FormData();
      f.set("bookingId", bk);
      expect((await startPayment(idle, f)).status).toBe("ok");
    }
    expect(rp.orders).toBe(2);
  });
});
