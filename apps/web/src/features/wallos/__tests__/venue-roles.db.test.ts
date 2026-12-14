import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, makeVenue, purgeTestData, q } from "@/test/fixtures";
import { grantVenueRoleByEmail, listVenueRoleAssignments, revokeVenueRole } from "@/features/wallos/venue-roles";
import { listManagedVenues } from "@/features/wallos/wall-manager/actions";

afterAll(purgeTestData);

function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}
const IDLE = { status: "idle" } as never;

describe("venue role grants (Wall Manager / Wall Consultant)", () => {
  it("a Wall Network admin grants Wall Manager by email; the manager then sees the venue; revoke removes it", async () => {
    const venueId = await makeVenue();
    const manager = await makeUser();
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "venue_admin");

    actAs(admin);
    const granted = await grantVenueRoleByEmail(IDLE, form({ venueId, email: manager.email.toUpperCase(), role: "wall_manager" }));
    expect(granted.status).toBe("ok");
    const team = await listVenueRoleAssignments(venueId);
    expect(team).toHaveLength(1);
    expect(team[0]).toMatchObject({ role: "wall_manager", email: manager.email });

    // Granting again is a no-op, not a second live row.
    expect((await grantVenueRoleByEmail(IDLE, form({ venueId, email: manager.email, role: "wall_manager" }))).status).toBe("ok");
    expect(await listVenueRoleAssignments(venueId)).toHaveLength(1);

    // Rule 34: a manager is not admin.
    const [u] = await q<{ role: string }>(`select role from "user" where id = $1`, [manager.id]);
    expect(u.role).toBe("artist");

    actAs(manager);
    expect((await listManagedVenues()).map((v: { id: string }) => v.id)).toContain(venueId);

    actAs(admin);
    expect((await revokeVenueRole(IDLE, form({ assignmentId: team[0].id }))).status).toBe("ok");
    expect(await listVenueRoleAssignments(venueId)).toHaveLength(0);
    actAs(manager);
    expect((await listManagedVenues()).map((v: { id: string }) => v.id)).not.toContain(venueId);
  });

  it("refuses an artist, an unknown email and an unknown venue", async () => {
    const venueId = await makeVenue();
    const someone = await makeUser();
    actAs(someone);
    expect((await grantVenueRoleByEmail(IDLE, form({ venueId, email: someone.email, role: "wall_manager" }))).status).toBe("error");

    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "venue_admin");
    actAs(admin);
    const unknown = await grantVenueRoleByEmail(IDLE, form({ venueId, email: "nobody-here@example.test", role: "wall_manager" }));
    expect(unknown).toMatchObject({ status: "error" });
    const noVenue = await grantVenueRoleByEmail(IDLE, form({ venueId: "betest_missing", email: someone.email, role: "wall_consultant" }));
    expect(noVenue).toMatchObject({ status: "error" });
  });
});
