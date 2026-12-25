import { afterAll, describe, expect, it } from "vitest";

import { makeArtwork, makeProfile, makeUser, makeVenue, purgeTestData, q, RUN, tid } from "@/test/fixtures";
import { wallSlotCard } from "@/features/share/cards";
import { resolveToken } from "@/features/physical-wall/data/tokens";
import { ensureSlotQrToken, getSlotPublicView } from "@/features/wallos/slot-qr";

afterAll(async () => {
  const like = `betest\\_${RUN}\\_%`;
  await q(`delete from pw_qr_tokens where subject_type = 'slot' and subject_id like $1`, [like]);
  // purgeTestData deletes venues but not the WallOS hierarchy under them
  // (on delete restrict everywhere), so remove it first.
  await q(`update exhibitions set wall_slot_id = null where wall_slot_id like $1 and kind = 'physical'`, [like]);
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

describe("permanent slot QR (Rule 22)", () => {
  it("issues one token per slot, resolves to the slot, and never changes", async () => {
    const slot = await makeSlot();
    const token = await ensureSlotQrToken(slot);
    expect(token).toBeTruthy();
    expect(await ensureSlotQrToken(slot)).toBe(token);
    const resolved = await resolveToken(token!);
    expect(resolved).toMatchObject({ ok: true, subject: { subjectType: "slot", subjectId: slot } });
    expect(await ensureSlotQrToken("betest_no_such_slot")).toBeNull();
  });

  it("replaces a slot token this server did not sign (seed data) with a signed one", async () => {
    const slot = await makeSlot();
    const unsigned = tid("qr");
    await q(`insert into pw_qr_tokens (token, subject_type, subject_id) values ($1, 'slot', $2)`, [unsigned, slot]);
    expect((await resolveToken(unsigned)).ok).toBe(false);
    const token = await ensureSlotQrToken(slot);
    expect(token).not.toBe(unsigned);
    expect(await resolveToken(token!)).toMatchObject({ ok: true, subject: { subjectType: "slot", subjectId: slot } });
    const [old] = await q<{ revoked_at: Date | null }>(`select revoked_at from pw_qr_tokens where token = $1`, [unsigned]);
    expect(old.revoked_at).not.toBeNull();
    expect(await ensureSlotQrToken(slot)).toBe(token);
  });

  it("an empty slot is a valid scan; a live show on the slot lists its public works", async () => {
    const slot = await makeSlot();
    const empty = await getSlotPublicView(slot);
    expect(empty).toMatchObject({ slotLabel: "A1", wallName: "North wall", roomName: "Lobby", exhibition: null, artworks: [] });

    const owner = await makeUser();
    const shown = await makeArtwork(owner.id, { title: "Shown", isPublic: true });
    const hidden = await makeArtwork(owner.id, { title: "Hidden", isPublic: false });
    const exh = tid("exh");
    await q(
      `insert into exhibitions (id, user_id, title, status, kind, wall_slot_id, start_date, end_date)
       values ($1, $2, 'Monsoon show', 'published', 'physical', $3, '2032-01-01', '2032-01-31')`,
      [exh, owner.id, slot]
    );
    for (const art of [shown, hidden]) {
      await q(`insert into exhibition_artworks (exhibition_id, artwork_id, display_order) values ($1, $2, 0)`, [exh, art]);
    }
    const view = await getSlotPublicView(slot);
    expect(view?.exhibition).toMatchObject({ id: exh, title: "Monsoon show" });
    expect(view?.artworks.map((a) => a.title)).toEqual(["Shown"]);
  });

  it("names only published artists, leaves blocked works out, and its share card holds no people or prices", async () => {
    const slot = await makeSlot();
    const named = await makeUser();
    await makeProfile(named.id, { published: true });
    const unnamed = await makeUser();
    await makeProfile(unnamed.id, { published: false });
    const a = await makeArtwork(named.id, { title: "By a published artist", pricePaise: 500000 });
    const b = await makeArtwork(unnamed.id, { title: "By an unpublished artist" });
    const blocked = await makeArtwork(named.id, { title: "Blocked work" });
    const exh = tid("exh");
    await q(
      `insert into exhibitions (id, user_id, title, status, kind, wall_slot_id, start_date, end_date)
       values ($1, $2, 'Winter show', 'published', 'physical', $3, '2033-01-01', '2033-01-31')`,
      [exh, named.id, slot]
    );
    for (const art of [a, b, blocked]) {
      await q(`insert into exhibition_artworks (exhibition_id, artwork_id, display_order) values ($1, $2, 0)`, [exh, art]);
    }
    // Blocked after it was hung (a block refuses new exhibition rows).
    const admin = await makeUser("admin");
    await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [tid("abk"), blocked, admin.id]);

    const view = await getSlotPublicView(slot);
    const byTitle = Object.fromEntries(view!.artworks.map((w) => [w.title, w.artistName]));
    expect(Object.keys(byTitle).sort()).toEqual(["By a published artist", "By an unpublished artist"]);
    expect(byTitle["By a published artist"]).toMatch(/^Artist /);
    expect(byTitle["By an unpublished artist"]).toBeNull();

    const card = wallSlotCard(view!);
    expect(card).toMatchObject({ title: "North wall, slot A1", exhibitionTitle: "Winter show" });
    const text = JSON.stringify(card);
    expect(text).not.toContain("Artist ");
    expect(text).not.toContain("5,000");
    expect(text).not.toContain(named.email);
  });
});
