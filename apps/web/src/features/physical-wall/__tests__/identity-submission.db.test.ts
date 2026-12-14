import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, purgeTestData, q } from "@/test/fixtures";
import {
  getMyIdentityStatus,
  listPendingVerifications,
  reviewIdentity,
  submitIdentityDocument,
} from "@/features/physical-wall/actions/identity";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeTestData);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

function review(verificationId: string, verdict: "approved" | "rejected", note = "") {
  const f = new FormData();
  f.set("verificationId", verificationId);
  f.set("verdict", verdict);
  f.set("note", note);
  return reviewIdentity({ status: "idle" } as never, f);
}

describe("artist identity submission (A0 -> A1)", () => {
  it("submits a document, lands in the admin queue, and approval verifies the artist", async () => {
    const artist = await makeUser();
    actAs(artist);
    expect(await getMyIdentityStatus()).toEqual({ verified: false, latest: null });

    const { id } = data(await submitIdentityDocument({ publicId: "artwall/identity/abc_123", docKind: "pan" }));
    expect((await getMyIdentityStatus())?.latest?.status).toBe("pending");
    const [u1] = await q<{ artist_verification_status: string }>(
      `select artist_verification_status from "user" where id = $1`,
      [artist.id]
    );
    expect(u1.artist_verification_status).toBe("pending");

    // A second submission while one is pending is refused.
    expect(errorOf(await submitIdentityDocument({ publicId: "artwall/identity/again" }))).toMatch(/waiting for review/);

    const reviewer = await makeUser("admin");
    await grantTestAdminRole(reviewer.id, "compliance_admin");
    actAs(reviewer);
    expect((await listPendingVerifications()).some((v) => v.id === id)).toBe(true);
    const state = await review(id, "approved");
    expect(state.status).toBe("ok");

    const [u2] = await q<{ identity_verified: boolean }>(`select identity_verified from "user" where id = $1`, [artist.id]);
    expect(u2.identity_verified).toBe(true);

    actAs(artist);
    expect((await getMyIdentityStatus())?.verified).toBe(true);
    expect(errorOf(await submitIdentityDocument({ publicId: "artwall/identity/third" }))).toMatch(/already verified/);
  });

  it("refuses an upload outside the identity folder", async () => {
    const artist = await makeUser();
    actAs(artist);
    for (const publicId of ["artwall/artwork/x", "artwall/identity/../artwork/x", "https://evil.example/x.png"]) {
      expect(errorOf(await submitIdentityDocument({ publicId }))).toMatch(/isn't an ArtWall identity document/);
    }
  });

  it("lets a rejected artist send a new document", async () => {
    const artist = await makeUser();
    actAs(artist);
    const { id } = data(await submitIdentityDocument({ publicId: "artwall/identity/blurry" }));
    const reviewer = await makeUser("admin");
    await grantTestAdminRole(reviewer.id, "compliance_admin");
    actAs(reviewer);
    await review(id, "rejected", "Too blurry");
    actAs(artist);
    const status = await getMyIdentityStatus();
    expect(status?.latest).toMatchObject({ status: "rejected", reviewNote: "Too blurry" });
    data(await submitIdentityDocument({ publicId: "artwall/identity/sharp" }));
  });
});
