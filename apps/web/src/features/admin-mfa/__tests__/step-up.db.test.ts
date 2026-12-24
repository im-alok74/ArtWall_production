import { afterAll, afterEach, describe, expect, it } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, purgeTestData, q } from "@/test/fixtures";
import { blockArtwork } from "@/features/physical-wall/actions/artwork-block";
import { grantAdminRole, revokeAdminRole } from "@/features/physical-wall/actions/admin-roles";
import { requireRolePage } from "@/features/physical-wall/authorize";
import { requestRoyaltyChange, reviewRoyaltyRequest } from "@/features/royalty/actions";

afterAll(purgeTestData);
afterEach(() => {
  delete process.env.ADMIN_MFA_REQUIRED;
  delete process.env.ADMIN_IP_ALLOWLIST;
});

const WALLET = "0x00000000000000000000000000000000000000e5";
const now = () => Math.floor(Date.now() / 1000);

/** The session as getSessionUser builds it from the JWT: aal plus the last TOTP time from `amr`. */
const session = (user: TestUser, mfaVerifiedAt: number | null) => ({ ...user, aal: "aal2", mfaVerifiedAt }) as TestUser;

const STALE = /fresh two-factor check/;

/**
 * Bible §106 step-up: with ADMIN_MFA_REQUIRED on, a sensitive admin action
 * needs a TOTP code from the last 10 minutes on top of an aal2 session, and
 * is refused before it changes anything.
 */
describe("step-up for sensitive admin actions (Bible §106)", () => {
  it("changes nothing while ADMIN_MFA_REQUIRED is off, even with no code on record", async () => {
    const boss = await makeUser("admin");
    await grantTestAdminRole(boss.id, "super_admin");
    const target = await makeUser("artist");
    actAs(session(boss, null));
    const granted = await grantAdminRole(target.id, "support_admin");
    expect(granted.ok).toBe(true);
  });

  it("refuses an admin role grant or revoke on a stale code, and allows it after a fresh one", async () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    const boss = await makeUser("admin");
    await grantTestAdminRole(boss.id, "super_admin");
    const target = await makeUser("artist");

    actAs(session(boss, now() - 11 * 60));
    expect(await grantAdminRole(target.id, "support_admin")).toEqual({ ok: false, error: expect.stringMatching(STALE) });
    const none = await q<{ n: string }>(`select count(*)::text as n from admin_role_assignments where user_id = $1`, [target.id]);
    expect(none[0].n).toBe("0");
    // An aal2 session with no TOTP entry at all is refused too.
    actAs(session(boss, null));
    expect(await grantAdminRole(target.id, "support_admin")).toMatchObject({ ok: false });

    actAs(session(boss, now() - 60));
    expect((await grantAdminRole(target.id, "support_admin")).ok).toBe(true);

    actAs(session(boss, now() - 20 * 60));
    expect(await revokeAdminRole(target.id, "support_admin")).toEqual({ ok: false, error: expect.stringMatching(STALE) });
    actAs(session(boss, now() - 5));
    expect(await revokeAdminRole(target.id, "support_admin")).toEqual({ ok: true, data: { revoked: true } });
  });

  it("refuses a royalty approval and a Blockchain Admin's own change on a stale code; the artist's own request is untouched", async () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    const artist = await makeUser("artist");
    const art = await makeArtwork(artist.id);
    actAs(session(artist, null));
    const asked = await requestRoyaltyChange({ artworkId: art, royaltyBps: 750, receiverAddress: WALLET, reason: "Gallery contract" });
    if (!asked.ok) throw new Error(asked.error);

    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(session(chainAdmin, now() - 30 * 60));
    expect(await reviewRoyaltyRequest({ id: asked.data.id, decision: "approve" })).toEqual({ ok: false, error: expect.stringMatching(STALE) });
    const still = await q<{ status: string }>(`select status from artwork_royalty_requests where id = $1`, [asked.data.id]);
    expect(still[0].status).toBe("pending");

    actAs(session(chainAdmin, now() - 30));
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "approve" })).ok).toBe(true);

    const other = await makeArtwork((await makeUser("artist")).id);
    actAs(session(chainAdmin, now() - 30 * 60));
    expect(await requestRoyaltyChange({ artworkId: other, royaltyBps: 500, receiverAddress: WALLET, reason: "Set by admin" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(STALE),
    });
    actAs(session(chainAdmin, now()));
    expect(await requestRoyaltyChange({ artworkId: other, royaltyBps: 500, receiverAddress: WALLET, reason: "Set by admin" })).toMatchObject({
      ok: true,
      data: { status: "approved" },
    });
  });

  it("leaves ordinary admin actions on the plain aal2 gate", async () => {
    process.env.ADMIN_MFA_REQUIRED = "true";
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork((await makeUser()).id);
    actAs(session(admin, now() - 3 * 60 * 60));
    expect((await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "checked the source" })).ok).toBe(true);
  });
});

/**
 * Bible §106 IP allowlisting. The test request comes from 10.0.0.x (the
 * next/headers mock in db-setup), read with the same trusted-header logic as
 * the rate limiter.
 */
describe("admin IP allowlist (Bible §106)", () => {
  const blockInput = (artworkId: string) => ({ artworkId, reason: "reported as a copy", justification: "checked the source" });

  it("allows every address while ADMIN_IP_ALLOWLIST is empty", async () => {
    process.env.ADMIN_IP_ALLOWLIST = "  ";
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    actAs(admin);
    expect((await blockArtwork(blockInput(await makeArtwork((await makeUser()).id)))).ok).toBe(true);
    await expect(requireRolePage("admin", "/physical-wall/admin")).resolves.toMatchObject({ id: admin.id });
  });

  it("refuses admin pages and actions from outside the list, and allows them from inside it", async () => {
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    actAs(admin);

    process.env.ADMIN_IP_ALLOWLIST = "192.0.2.1, 2001:db8::/32";
    const art = await makeArtwork((await makeUser()).id);
    expect(await blockArtwork(blockInput(art))).toEqual({ ok: false, error: "Admin actions are not allowed from this network." });
    const blocked = await q<{ n: string }>(`select count(*)::text as n from pw_audit_log where subject_id = $1`, [art]);
    expect(blocked[0].n).toBe("0");
    await expect(requireRolePage("admin", "/physical-wall/admin")).rejects.toThrow("redirect:/physical-wall");

    process.env.ADMIN_IP_ALLOWLIST = "192.0.2.1, 10.0.0.0/24";
    expect((await blockArtwork(blockInput(art))).ok).toBe(true);
    await expect(requireRolePage("admin", "/physical-wall/admin")).resolves.toMatchObject({ id: admin.id });
  });

  it("lets nobody in when nothing in the list parses", async () => {
    process.env.ADMIN_IP_ALLOWLIST = "10.0.0.0/33, not-an-ip";
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    actAs(admin);
    expect(await blockArtwork(blockInput(await makeArtwork((await makeUser()).id)))).toMatchObject({ ok: false });
  });

  it("does not touch non-admin pages", async () => {
    process.env.ADMIN_IP_ALLOWLIST = "192.0.2.1";
    const artist = await makeUser();
    actAs(artist);
    await expect(requireRolePage("artist", "/physical-wall/account")).resolves.toMatchObject({ id: artist.id });
  });
});
