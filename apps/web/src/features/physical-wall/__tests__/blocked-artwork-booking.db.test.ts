import { afterAll, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeBooking, makeSlots, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

const grid = vi.hoisted(() => ({ id: "" }));
vi.mock("@/features/physical-wall/data/wall", async (orig) => ({
  ...(await orig<object>()),
  getActiveGrid: vi.fn(async () => ({ id: grid.id, name: "test", rowCount: 1, colCount: 20, isTemplate: false, active: true, version: 1 })),
  getOccupancyPct: vi.fn(async () => 0),
}));

import { attachArtwork, reserveBooking } from "@/features/physical-wall/actions/booking";

/**
 * Bible §69 invariant 4 on the physical wall (0121): a booking is how a work
 * gets onto a pw slot, so a blocked work must be refused there exactly as
 * 0092 refuses it on an exhibition or a virtual wall.
 */

afterAll(async () => {
  await q(`delete from artwork_blocks where id like 'betest\\_%'`);
  await purgeTestData();
});

const idle = { status: "idle" } as never;

async function setup(n: number) {
  const slots = await makeSlots(n);
  grid.id = (await q<{ grid_id: string }>(`select grid_id from pw_slots where id = $1`, [slots[0]]))[0].grid_id;
  const artist = await makeUser();
  actAs(artist);
  return { slots, artist };
}

const block = (artworkId: string) =>
  q(`insert into artwork_blocks (id, artwork_id, reason) values ($1, $2, 'reported as a copy')`, [tid("abk"), artworkId]);

describe("blocked artwork on a physical-wall booking (0121)", () => {
  it("the trigger refuses a blocked work on a booked slot, by insert or by update", async () => {
    const { slots, artist } = await setup(2);
    const art = await makeArtwork(artist.id);
    await block(art);
    const bk = await makeBooking(artist.id, [slots[0]], { status: "held" });

    await expect(
      q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art])
    ).rejects.toThrow(/ARTWORK_BLOCKED/);
    await expect(
      q(`insert into pw_booking_slots (booking_id, slot_id, quoted_price_paise, artwork_id) values ($1, $2, 0, $3)`, [
        bk,
        slots[1],
        art,
      ])
    ).rejects.toThrow(/ARTWORK_BLOCKED/);
  });

  it("a booking that already held the work before the block can still be changed and cleared", async () => {
    const { slots, artist } = await setup(1);
    const art = await makeArtwork(artist.id);
    const bk = await makeBooking(artist.id, slots, { status: "paid" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art]);
    await block(art);

    // Same work written again (an unchanged re-sync) and status changes pass...
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art]);
    await q(`update pw_bookings set status = 'cancelled' where id = $1`, [bk]);
    // ...and taking the work off the slot is always allowed.
    await q(`update pw_booking_slots set artwork_id = null where booking_id = $1`, [bk]);
    const rows = await q<{ artwork_id: string | null }>(`select artwork_id from pw_booking_slots where booking_id = $1`, [bk]);
    expect(rows).toEqual([{ artwork_id: null }]);
  });

  it("the booking actions refuse a blocked work with a readable reason, and hold nothing", async () => {
    const { slots, artist } = await setup(2);
    const art = await makeArtwork(artist.id, { title: "Copied canvas" });
    await block(art);

    const f = new FormData();
    f.append("slotIds", slots[0]);
    f.set("durationDays", "7");
    f.set("startDate", "2031-09-01");
    f.set(`artwork_${slots[0]}`, art);
    const reserved = await reserveBooking(idle, f);
    expect(reserved).toMatchObject({ status: "error" });
    expect((reserved as { message: string }).message).toMatch(/Copied canvas has been blocked/);
    expect(await q(`select 1 from pw_booking_slots where slot_id = $1`, [slots[0]])).toHaveLength(0);

    const bk = await makeBooking(artist.id, [slots[1]], { status: "held" });
    const a = new FormData();
    a.set("bookingId", bk);
    a.set("artworkId", art);
    a.set("slotId", slots[1]);
    const attached = await attachArtwork(idle, a);
    expect(attached).toMatchObject({ status: "error" });
    expect((attached as { message: string }).message).toMatch(/blocked/);
    const [row] = await q<{ artwork_id: string | null }>(`select artwork_id from pw_booking_slots where booking_id = $1`, [bk]);
    expect(row.artwork_id).toBeNull();
  });
});
