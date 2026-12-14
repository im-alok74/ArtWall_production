import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeUser, purgeTestData, q } from "@/test/fixtures";
import { hasVenueRole } from "@/features/physical-wall/authorize";
import {
  addVenueSlotForm,
  addVenueWallForm,
  getVenueDashboard,
  grantVenueTeamForm,
  listMyOwnedVenues,
  registerVenueForm,
  removeVenueTeamForm,
} from "@/features/venue/actions";
import { listManagedVenues } from "@/features/wallos/wall-manager/actions";

// registerVenueForm mints real ids (venue_/org_), which the betest_ purge does
// not match, so this suite removes what it registered itself, children first.
const created: { venueId: string }[] = [];
afterAll(async () => {
  for (const { venueId } of created) {
    const buildings = `select id from buildings where venue_id = $1`;
    const floors = `select id from floors where building_id in (${buildings})`;
    const rooms = `select id from rooms_zones where floor_id in (${floors})`;
    const walls = `select id from walls where room_zone_id in (${rooms})`;
    await q(`delete from slots where wall_id in (${walls})`, [venueId]);
    await q(`delete from walls where room_zone_id in (${rooms})`, [venueId]);
    await q(`delete from rooms_zones where floor_id in (${floors})`, [venueId]);
    await q(`delete from floors where building_id in (${buildings})`, [venueId]);
    await q(`delete from buildings where venue_id = $1`, [venueId]);
    const [v] = await q<{ organization_id: string }>(`delete from venues where id = $1 returning organization_id`, [venueId]);
    if (v) await q(`delete from organizations where id = $1`, [v.organization_id]);
  }
  await purgeTestData();
});

function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}
const IDLE = { status: "idle" } as never;
const venueIdOf = (state: Awaited<ReturnType<typeof registerVenueForm>>) =>
  (state.status === "ok" ? (state.data as { venueId: string }) : { venueId: "" }).venueId;

async function register(values: Partial<Record<string, string>> = {}) {
  const state = await registerVenueForm(
    IDLE,
    form({
      organizationName: "Test Hospitality",
      venueName: "Test Cafe",
      venueType: "cafe",
      city: "Jaipur",
      pincode: "302001",
      waasTier: "pro",
      ...values,
    } as Record<string, string>)
  );
  if (state.status === "ok") created.push({ venueId: venueIdOf(state) });
  return state;
}

describe("venue owner self-serve", () => {
  it("registers a venue, builds walls and slots, and hands running it to a Wall Manager", async () => {
    const owner = await makeUser();
    actAs(owner);
    const reg = await register();
    expect(reg.status).toBe("ok");
    const venueId = venueIdOf(reg);

    const [venue] = await q<{ listed: boolean; waas_tier: string; created_by: string }>(
      `select listed, waas_tier, created_by from venues where id = $1`,
      [venueId]
    );
    expect(venue).toEqual({ listed: false, waas_tier: "pro", created_by: owner.id });
    // Locked Rule 34: owning a venue does not change the user tier.
    const [u] = await q<{ role: string }>(`select role from "user" where id = $1`, [owner.id]);
    expect(u.role).toBe("artist");

    expect((await listMyOwnedVenues()).map((v) => v.id)).toEqual([venueId]);

    // First wall creates the default building/floor/room once; the second reuses it.
    expect((await addVenueWallForm(IDLE, form({ venueId, name: "Counter wall", widthCm: "300", heightCm: "" }))).status).toBe("ok");
    expect((await addVenueWallForm(IDLE, form({ venueId, name: "Window wall", widthCm: "", heightCm: "" }))).status).toBe("ok");
    const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from buildings where venue_id = $1`, [venueId]);
    expect(n).toBe(1);

    let dash = await getVenueDashboard(venueId);
    expect(dash?.walls.map((w) => w.name)).toEqual(["Counter wall", "Window wall"]);
    expect(dash?.walls[0].widthCm).toBe(300);
    const wallId = dash!.walls[0].id;
    expect((await addVenueSlotForm(IDLE, form({ venueId, wallId, label: "A1" }))).status).toBe("ok");
    dash = await getVenueDashboard(venueId);
    expect(dash?.walls[0].slots).toEqual([expect.objectContaining({ label: "A1", live: null })]);
    expect((await listMyOwnedVenues())[0]).toMatchObject({ wallCount: 2, slotCount: 1, liveCount: 0 });

    // Team: the owner adds a Wall Manager, who then sees the venue at /wall-manager.
    const manager = await makeUser();
    expect((await grantVenueTeamForm(IDLE, form({ venueId, email: manager.email, role: "wall_manager" }))).status).toBe("ok");
    dash = await getVenueDashboard(venueId);
    const managerRow = dash!.team.find((m) => m.role === "wall_manager");
    expect(managerRow?.email).toBe(manager.email);
    actAs(manager);
    expect((await listManagedVenues()).map((v: { id: string }) => v.id)).toContain(venueId);
    // A manager is not the owner.
    expect(await getVenueDashboard(venueId)).toBeNull();
    expect((await addVenueWallForm(IDLE, form({ venueId, name: "Sneaky", widthCm: "", heightCm: "" }))).status).toBe("error");

    actAs(owner);
    expect((await removeVenueTeamForm(IDLE, form({ venueId, assignmentId: managerRow!.id }))).status).toBe("ok");
    actAs(manager);
    expect((await listManagedVenues()).map((v: { id: string }) => v.id)).not.toContain(venueId);
  });

  it("refuses strangers, a slot on another venue's wall, and removing the owner", async () => {
    const owner = await makeUser();
    actAs(owner);
    const a = { venueId: venueIdOf(await register({ venueName: "Venue A" })) };
    const b = { venueId: venueIdOf(await register({ venueName: "Venue B" })) };
    await addVenueWallForm(IDLE, form({ venueId: b.venueId, name: "B wall", widthCm: "", heightCm: "" }));
    const bWall = (await getVenueDashboard(b.venueId))!.walls[0].id;
    const cross = await addVenueSlotForm(IDLE, form({ venueId: a.venueId, wallId: bWall, label: "X" }));
    expect(cross).toMatchObject({ status: "error", message: "That wall is not part of this venue." });

    const ownerRow = (await getVenueDashboard(a.venueId))!.team.find((m) => m.role === "venue_owner")!;
    expect((await removeVenueTeamForm(IDLE, form({ venueId: a.venueId, assignmentId: ownerRow.id }))).status).toBe("error");

    const stranger = await makeUser();
    actAs(stranger);
    expect(await hasVenueRole({ id: stranger.id } as never, a.venueId, "venue_owner")).toBe(false);
    expect(await getVenueDashboard(a.venueId)).toBeNull();
    expect((await grantVenueTeamForm(IDLE, form({ venueId: a.venueId, email: stranger.email, role: "wall_manager" }))).status).toBe("error");
    expect(await listMyOwnedVenues()).toEqual([]);

    const bad = await register({ pincode: "12" });
    expect(bad).toMatchObject({ status: "error", message: "A PIN code is 6 digits." });
  });
});
