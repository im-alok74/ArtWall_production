import { afterEach, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import {
  grantTestVenueRole,
  makeArtwork,
  makeBooking,
  makeSlots,
  makeUser,
  makeVenue,
  purgeTestData,
  q,
  tid,
} from "@/test/fixtures";
import {
  saveSlotPricing,
  saveVenueDetails,
  searchWalls,
  setSlotStatus,
  setVenueListed,
} from "@/features/wallos/wall-manager/actions";
import { placeArtworkOnSlot } from "@/features/wallos/virtual-wall/actions";
import type { Result } from "@/features/physical-wall/action-state";

/**
 * Slot status (migration 0120, Bible §69 invariant 15: a decommissioned slot
 * cannot accept an exhibition). The triggers are tested by writing straight
 * to the tables, because the invariant has to hold for every writer and not
 * only for the server actions.
 */

const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

async function makeVenueWithSlots(n = 1) {
  const venueId = await makeVenue();
  const ids = { building: tid("bldg"), floor: tid("floor"), zone: tid("zone"), wall: tid("wall") };
  await q(`insert into buildings (id, venue_id, name) values ($1,$2,'B')`, [ids.building, venueId]);
  await q(`insert into floors (id, building_id, name, level) values ($1,$2,'G',0)`, [ids.floor, ids.building]);
  await q(`insert into rooms_zones (id, floor_id, name) values ($1,$2,'Room')`, [ids.zone, ids.floor]);
  await q(`insert into walls (id, room_zone_id, name) values ($1,$2,'Wall')`, [ids.wall, ids.zone]);
  const slotIds: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const slotId = tid("slot");
    await q(`insert into slots (id, wall_id, label) values ($1,$2,$3)`, [slotId, ids.wall, `S${i + 1}`]);
    slotIds.push(slotId);
  }
  return { venueId, slotIds };
}

async function makeExhibition(ownerId: string, slotId: string | null, status: string) {
  const id = tid("exh");
  await q(
    `insert into exhibitions (id, user_id, title, status, kind, wall_slot_id, start_date, end_date)
     values ($1, $2, 'betest show', $3, 'physical', $4, '2033-01-01', '2033-01-31')`,
    [id, ownerId, status, slotId]
  );
  return id;
}

const setStatus = (slotId: string, status: string) =>
  q(`update slots set status = $2 where id = $1`, [slotId, status]);

afterEach(async () => {
  const like = "betest\\_%";
  await q(`delete from virtual_wall_placements where slot_id like $1`, [like]);
  await q(`update pw_slots set wallos_slot_id = null where wallos_slot_id like $1`, [like]);
  await q(`update exhibitions set wall_slot_id = null where wall_slot_id like $1`, [like]);
  await q(`delete from slots where id like $1`, [like]);
  await q(`delete from walls where id like $1`, [like]);
  await q(`delete from rooms_zones where id like $1`, [like]);
  await q(`delete from floors where id like $1`, [like]);
  await q(`delete from buildings where id like $1`, [like]);
  await q(`delete from venue_role_assignments where id like $1`, [like]);
  await q(`delete from venues where id like $1`, [like]);
  await q(`delete from organizations where id like $1`, [like]);
  await purgeTestData();
  actAs(null);
});

describe("slot status triggers (0120)", () => {
  it("new slots are active, and the column refuses an unknown status", async () => {
    const { slotIds } = await makeVenueWithSlots();
    const [row] = await q<{ status: string }>(`select status from slots where id = $1`, [slotIds[0]]);
    expect(row.status).toBe("active");
    await expect(setStatus(slotIds[0], "broken")).rejects.toThrow(/slots_status_check/);
  });

  it("refuses an exhibition on a decommissioned or paused slot", async () => {
    const owner = await makeUser();
    const { slotIds } = await makeVenueWithSlots(2);
    await setStatus(slotIds[0], "decommissioned");
    await setStatus(slotIds[1], "paused");

    await expect(makeExhibition(owner.id, slotIds[0], "scheduled")).rejects.toThrow(/SLOT_NOT_ACTIVE/);
    await expect(makeExhibition(owner.id, slotIds[1], "draft")).rejects.toThrow(/SLOT_NOT_ACTIVE/);

    // Moving an existing show onto the retired slot is refused too.
    const exh = await makeExhibition(owner.id, null, "approved");
    await expect(
      q(`update exhibitions set wall_slot_id = $2, status = 'scheduled' where id = $1`, [exh, slotIds[0]])
    ).rejects.toThrow(/SLOT_NOT_ACTIVE/);
  });

  it("a pause leaves a live show alone, but it cannot go live again until the slot resumes", async () => {
    const owner = await makeUser();
    const { slotIds } = await makeVenueWithSlots();
    const exh = await makeExhibition(owner.id, slotIds[0], "published");

    await setStatus(slotIds[0], "paused");
    await q(`update exhibitions set status = 'paused' where id = $1`, [exh]);
    await expect(q(`update exhibitions set status = 'published' where id = $1`, [exh])).rejects.toThrow(
      /SLOT_NOT_ACTIVE/
    );

    await setStatus(slotIds[0], "active");
    await q(`update exhibitions set status = 'published' where id = $1`, [exh]);
    const [row] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [exh]);
    expect(row.status).toBe("published");
  });

  it("refuses to decommission a slot with a live show, and allows it once the show has ended", async () => {
    const owner = await makeUser();
    const { slotIds } = await makeVenueWithSlots();
    const exh = await makeExhibition(owner.id, slotIds[0], "published");

    await expect(setStatus(slotIds[0], "decommissioned")).rejects.toThrow(/SLOT_IN_USE/);
    await q(`update exhibitions set status = 'ending' where id = $1`, [exh]);
    await q(`update exhibitions set status = 'ended' where id = $1`, [exh]);
    await setStatus(slotIds[0], "decommissioned");
  });

  it("refuses to decommission a slot whose paused show is waiting in review (0132)", async () => {
    const owner = await makeUser();
    const { slotIds } = await makeVenueWithSlots();
    const exh = await makeExhibition(owner.id, slotIds[0], "paused");
    await q(`update exhibitions set status = 'review' where id = $1`, [exh]);

    await expect(setStatus(slotIds[0], "decommissioned")).rejects.toThrow(/SLOT_IN_USE/);

    await q(`update exhibitions set status = 'ending' where id = $1`, [exh]);
    await q(`update exhibitions set status = 'ended' where id = $1`, [exh]);
    await setStatus(slotIds[0], "decommissioned");
  });

  it("a show in review on a paused slot cannot go live until the slot resumes", async () => {
    const owner = await makeUser();
    const { slotIds } = await makeVenueWithSlots();
    const exh = await makeExhibition(owner.id, slotIds[0], "paused");

    await setStatus(slotIds[0], "paused");
    // Asking to resume changes nothing on the wall, so it is not refused...
    await q(`update exhibitions set status = 'review' where id = $1`, [exh]);
    // ...but going live again is.
    await expect(q(`update exhibitions set status = 'published' where id = $1`, [exh])).rejects.toThrow(
      /SLOT_NOT_ACTIVE/
    );

    await setStatus(slotIds[0], "active");
    await q(`update exhibitions set status = 'published' where id = $1`, [exh]);
  });

  it("decommissioned is terminal", async () => {
    const { slotIds } = await makeVenueWithSlots();
    await setStatus(slotIds[0], "decommissioned");
    await expect(setStatus(slotIds[0], "active")).rejects.toThrow(/SLOT_DECOMMISSIONED/);
    await expect(setStatus(slotIds[0], "paused")).rejects.toThrow(/SLOT_DECOMMISSIONED/);
  });

  it("refuses a virtual placement on a slot that is not active", async () => {
    const owner = await makeUser();
    const artworkId = await makeArtwork(owner.id);
    const { slotIds } = await makeVenueWithSlots();
    await setStatus(slotIds[0], "paused");
    await expect(
      q(`insert into virtual_wall_placements (id, slot_id, artwork_id) values ($1, $2, $3)`, [
        tid("vwp"),
        slotIds[0],
        artworkId,
      ])
    ).rejects.toThrow(/SLOT_NOT_ACTIVE/);
  });

  it("refuses a physical-wall booking on a flat slot whose hierarchy slot is retired", async () => {
    const artist = await makeUser();
    const { slotIds } = await makeVenueWithSlots();
    const [pwSlot] = await makeSlots(1);
    await q(`update pw_slots set wallos_slot_id = $2 where id = $1`, [pwSlot, slotIds[0]]);

    // A booking that has not finished keeps the slot from being retired...
    await makeBooking(artist.id, [pwSlot], { status: "paid", start: "2031-03-01" });
    await expect(setStatus(slotIds[0], "decommissioned")).rejects.toThrow(/SLOT_IN_USE/);

    // ...and a paused slot cannot take a new booking.
    await setStatus(slotIds[0], "paused");
    const [otherPw] = await makeSlots(1);
    await expect(makeBooking(artist.id, [pwSlot, otherPw], { start: "2032-03-01" })).rejects.toThrow(
      /SLOT_NOT_ACTIVE/
    );
  });
});

describe("setSlotStatus (Wall Manager action)", () => {
  it("a wall_manager can pause and resume their own slot, and each change is audited", async () => {
    const { venueId, slotIds } = await makeVenueWithSlots();
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, venueId, "wall_manager");
    actAs(user);

    expect(errorOf(await setSlotStatus({ slotId: slotIds[0], status: "paused" }))).toBeNull();
    expect(errorOf(await setSlotStatus({ slotId: slotIds[0], status: "active" }))).toBeNull();

    const audit = await q<{ before: { status: string }; after: { status: string } }>(
      `select before, after from pw_audit_log
       where action = 'wall_manager.slot_status' and subject_id = $1 order by id`,
      [slotIds[0]]
    );
    expect(audit.map((a) => [a.before.status, a.after.status])).toEqual([
      ["active", "paused"],
      ["paused", "active"],
    ]);
  });

  it("refuses a wall_manager of another venue", async () => {
    const a = await makeVenueWithSlots();
    const b = await makeVenueWithSlots();
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, a.venueId, "wall_manager");
    actAs(user);

    expect((await setSlotStatus({ slotId: b.slotIds[0], status: "paused" })).ok).toBe(false);
    const [row] = await q<{ status: string }>(`select status from slots where id = $1`, [b.slotIds[0]]);
    expect(row.status).toBe("active");
  });

  it("needs a reason to decommission, refuses while a show is live, and never brings a slot back", async () => {
    const { venueId, slotIds } = await makeVenueWithSlots();
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, venueId, "wall_manager");
    actAs(user);

    expect(errorOf(await setSlotStatus({ slotId: slotIds[0], status: "decommissioned" }))).toMatch(/why/i);

    const owner = await makeUser();
    const exh = await makeExhibition(owner.id, slotIds[0], "installing");
    expect(
      errorOf(await setSlotStatus({ slotId: slotIds[0], status: "decommissioned", reason: "Wall removed" }))
    ).toMatch(/still scheduled, live/i);

    await q(`update exhibitions set status = 'cancelled' where id = $1`, [exh]);
    expect(
      errorOf(await setSlotStatus({ slotId: slotIds[0], status: "decommissioned", reason: "Wall removed" }))
    ).toBeNull();
    expect(errorOf(await setSlotStatus({ slotId: slotIds[0], status: "active" }))).toMatch(/cannot be brought back/i);
  });

  it("refuses to retire a slot while its show is in review, with the same sentence", async () => {
    const { venueId, slotIds } = await makeVenueWithSlots();
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, venueId, "wall_manager");
    const owner = await makeUser();
    const exh = await makeExhibition(owner.id, slotIds[0], "paused");
    await q(`update exhibitions set status = 'review' where id = $1`, [exh]);
    actAs(user);

    expect(
      errorOf(await setSlotStatus({ slotId: slotIds[0], status: "decommissioned", reason: "Wall removed" }))
    ).toMatch(/still scheduled, live/i);
    const [row] = await q<{ status: string }>(`select status from slots where id = $1`, [slotIds[0]]);
    expect(row.status).toBe("active");
  });

  it("the server action refuses a virtual placement on a paused slot with a reason", async () => {
    const { venueId, slotIds } = await makeVenueWithSlots();
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, venueId, "wall_manager");
    const artworkId = await makeArtwork(user.id);
    actAs(user);
    await setSlotStatus({ slotId: slotIds[0], status: "paused" });

    expect(errorOf(await placeArtworkOnSlot({ slotId: slotIds[0], artworkId }))).toMatch(/paused/);
  });

  it("the artist-facing search does not count or price a slot that is not active", async () => {
    const { venueId, slotIds } = await makeVenueWithSlots(2);
    const user = await makeUser("artist");
    await grantTestVenueRole(user.id, venueId, "wall_manager");
    actAs(user);
    const city = `Betest ${tid("city").slice(-6)}`;
    await saveVenueDetails({ venueId, city, venueType: "cafe" });
    await saveSlotPricing({ slotId: slotIds[0], priceRupees: 900 });
    await saveSlotPricing({ slotId: slotIds[1], priceRupees: 2500 });
    expect((await setVenueListed(venueId, true)).ok).toBe(true);

    actAs(null);
    let [row] = await searchWalls({ city });
    expect(row).toMatchObject({ availableSlots: 2, fromPaise: 90_000 });

    actAs(user);
    await setSlotStatus({ slotId: slotIds[0], status: "paused" });
    actAs(null);
    [row] = await searchWalls({ city });
    expect(row).toMatchObject({ availableSlots: 1, fromPaise: 250_000 });
  });
});
