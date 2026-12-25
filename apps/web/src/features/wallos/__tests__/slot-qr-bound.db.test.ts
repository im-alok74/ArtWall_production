import { afterAll, describe, expect, it } from "vitest";

import { makeArtwork, makeUser, makeVenue, purgeTestData, q, RUN, tid } from "@/test/fixtures";
import { ensureSlotQrToken } from "@/features/wallos/slot-qr";

/**
 * Bible §69 invariant 12 and Locked Rule 22 (migration 0122): once a token
 * names a slot it names that slot for good. Tested at the table, because the
 * point is that no writer can re-point a printed code.
 */

afterAll(async () => {
  const like = `betest\\_${RUN}\\_%`;
  await q(`delete from pw_qr_tokens where token like $1 or subject_id like $1`, [like]);
  await q(`delete from slots where id like $1`, [like]);
  await q(`delete from walls where id like $1`, [like]);
  await q(`delete from rooms_zones where id like $1`, [like]);
  await q(`delete from floors where id like $1`, [like]);
  await q(`delete from buildings where id like $1`, [like]);
  await purgeTestData();
});

async function makeSlot() {
  const venueId = await makeVenue();
  const b = tid("bldg"), f = tid("floor"), z = tid("zone"), w = tid("wall"), s = tid("slot");
  await q(`insert into buildings (id, venue_id, name) values ($1, $2, 'Main')`, [b, venueId]);
  await q(`insert into floors (id, building_id, name) values ($1, $2, 'Ground')`, [f, b]);
  await q(`insert into rooms_zones (id, floor_id, name) values ($1, $2, 'Lobby')`, [z, f]);
  await q(`insert into walls (id, room_zone_id, name) values ($1, $2, 'North wall')`, [w, z]);
  await q(`insert into slots (id, wall_id, label) values ($1, $2, 'A1')`, [s, w]);
  return s;
}

describe("slot QR stays slot-bound (0122)", () => {
  it("a slot token cannot be moved to another slot or to an artwork", async () => {
    const [slotA, slotB] = [await makeSlot(), await makeSlot()];
    const art = await makeArtwork((await makeUser()).id);
    const token = (await ensureSlotQrToken(slotA))!;

    await expect(q(`update pw_qr_tokens set subject_id = $2 where token = $1`, [token, slotB])).rejects.toThrow(
      /SLOT_QR_SLOT_BOUND/
    );
    await expect(
      q(`update pw_qr_tokens set subject_type = 'artwork', subject_id = $2 where token = $1`, [token, art])
    ).rejects.toThrow(/SLOT_QR_SLOT_BOUND/);

    const [row] = await q<{ subject_type: string; subject_id: string }>(
      `select subject_type, subject_id from pw_qr_tokens where token = $1`,
      [token]
    );
    expect(row).toEqual({ subject_type: "slot", subject_id: slotA });
  });

  it("an artwork code cannot be turned into a slot code", async () => {
    const slot = await makeSlot();
    const art = await makeArtwork((await makeUser()).id);
    const token = tid("qr");
    await q(`insert into pw_qr_tokens (token, subject_type, subject_id) values ($1, 'artwork', $2)`, [token, art]);
    await expect(
      q(`update pw_qr_tokens set subject_type = 'slot', subject_id = $2 where token = $1`, [token, slot])
    ).rejects.toThrow(/SLOT_QR_SLOT_BOUND/);
  });

  it("revoking a slot token still works, and a fresh one names the same slot", async () => {
    const slot = await makeSlot();
    const first = (await ensureSlotQrToken(slot))!;
    await q(`update pw_qr_tokens set revoked_at = now() where token = $1`, [first]);
    const second = (await ensureSlotQrToken(slot))!;
    expect(second).not.toBe(first);
    const rows = await q<{ subject_id: string }>(`select subject_id from pw_qr_tokens where token = any($1::text[])`, [
      [first, second],
    ]);
    expect(rows.map((r) => r.subject_id)).toEqual([slot, slot]);
  });

  it("a slot token must name a real slot and can never expire", async () => {
    const slot = await makeSlot();
    await expect(
      q(`insert into pw_qr_tokens (token, subject_type, subject_id) values ($1, 'slot', 'betest_no_such_slot')`, [
        tid("qr"),
      ])
    ).rejects.toThrow(/SLOT_QR_UNKNOWN_SLOT/);
    await expect(
      q(
        `insert into pw_qr_tokens (token, subject_type, subject_id, expires_at) values ($1, 'slot', $2, now() + interval '1 day')`,
        [tid("qr"), slot]
      )
    ).rejects.toThrow(/pw_qr_tokens_slot_never_expires/);
  });
});
