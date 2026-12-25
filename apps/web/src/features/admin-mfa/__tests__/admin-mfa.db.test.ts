import { afterAll, afterEach, describe, expect, it } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, purgeTestData } from "@/test/fixtures";
import { blockArtwork, listBlockedArtworks } from "@/features/physical-wall/actions/artwork-block";
import { requireRolePage } from "@/features/physical-wall/authorize";

afterAll(purgeTestData);
afterEach(() => {
  delete process.env.ADMIN_MFA_REQUIRED;
});

const withAal = (user: TestUser, aal: "aal1" | "aal2") => ({ ...user, aal }) as TestUser;

/**
 * Bible §106: with ADMIN_MFA_REQUIRED on, admin pages and admin actions need
 * an aal2 session. The session mock passes `aal` through exactly as
 * getSessionUser would read it from the verified JWT.
 */
describe("admin two-factor gate (Bible §106)", () => {
  it("changes nothing while ADMIN_MFA_REQUIRED is off", async () => {
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork((await makeUser()).id);
    actAs(withAal(admin, "aal1"));
    const r = await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "checked the source" });
    expect(r.ok).toBe(true);
    await expect(requireRolePage("admin", "/physical-wall/admin")).resolves.toMatchObject({ id: admin.id });
  });

  it("refuses an aal1 admin's action with a clear message, and sends their page to the code step", async () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork((await makeUser()).id);

    actAs(withAal(admin, "aal1"));
    const refused = await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "checked the source" });
    expect(refused).toEqual({ ok: false, error: expect.stringMatching(/two-factor/) });
    expect(await listBlockedArtworks()).toEqual([]);
    await expect(requireRolePage("admin", "/physical-wall/admin/ledger")).rejects.toThrow(
      "redirect:/physical-wall/admin-mfa?next=%2Fphysical-wall%2Fadmin%2Fledger"
    );

    actAs(withAal(admin, "aal2"));
    const allowed = await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "checked the source" });
    expect(allowed.ok).toBe(true);
    await expect(requireRolePage("admin", "/physical-wall/admin")).resolves.toMatchObject({ id: admin.id });
  });

  it("does not touch non-admin checks", async () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    const artist = await makeUser();
    actAs(withAal(artist, "aal1"));
    await expect(requireRolePage("artist", "/physical-wall/account")).resolves.toMatchObject({ id: artist.id });
  });
});
