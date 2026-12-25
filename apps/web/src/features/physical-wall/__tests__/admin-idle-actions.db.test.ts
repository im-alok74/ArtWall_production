import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actAs, setTestCookie } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { IDLE } from "@/features/physical-wall/action-state";
import { closeGrievance } from "@/features/physical-wall/actions/admin-ops";
import { AdminIdleError, requireAdminRole, requireRole } from "@/features/physical-wall/authorize";
import { ADMIN_ACTIVITY_COOKIE, signAdminTimer } from "@/lib/admin-idle";

/**
 * Bible §106: admin sessions time out after 30 idle minutes. The proxy covers
 * the admin pages; these check that admin server actions refuse a stale timer
 * too, once ADMIN_IDLE_TIMEOUT_MINUTES is set, and change nothing while it is not.
 */
const MIN = 60_000;
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const timerAt = (msAgo: number) => setTestCookie(ADMIN_ACTIVITY_COOKIE, signAdminTimer(Date.now() - msAgo));

beforeEach(() => {
  vi.stubEnv("SERVER_SECRET", "test-secret-admin-idle");
  vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", "30");
});
afterEach(() => {
  setTestCookie(ADMIN_ACTIVITY_COOKIE, null);
  vi.unstubAllEnvs();
});
const grievanceIds: string[] = [];
afterAll(async () => {
  await q(`delete from pw_grievances where id = any($1)`, [grievanceIds]);
  await purgeTestData();
});

async function openGrievance(): Promise<string> {
  const id = tid("gr");
  grievanceIds.push(id);
  await q(
    `insert into pw_grievances (id, contact, subject, body, status, due_at)
     values ($1, 'g@example.test', 'Test', 'A test grievance body', 'open', now() + interval '30 days')`,
    [id]
  );
  return id;
}

describe("admin server actions and the idle timer (§106)", () => {
  it("a fresh admin is allowed, and the action renews the timer", async () => {
    const admin = await makeUser("admin");
    actAs(admin);
    timerAt(5 * MIN);
    const id = await openGrievance();

    const result = await closeGrievance(IDLE, form({ grievanceId: id }));
    expect(result.status).toBe("ok");
    const [row] = await q<{ status: string }>(`select status from pw_grievances where id = $1`, [id]);
    expect(row.status).toBe("closed");
  });

  it("a stale admin is refused and nothing is written", async () => {
    const admin = await makeUser("admin");
    actAs(admin);
    timerAt(31 * MIN);
    const id = await openGrievance();

    const result = await closeGrievance(IDLE, form({ grievanceId: id }));
    expect(result).toMatchObject({ status: "error", message: expect.stringMatching(/timed out after 30 minutes/) });
    const [row] = await q<{ status: string }>(`select status from pw_grievances where id = $1`, [id]);
    expect(row.status).toBe("open");
  });

  it("a missing or forged timer is refused", async () => {
    actAs(await makeUser("admin"));
    await expect(requireRole("admin")).rejects.toBeInstanceOf(AdminIdleError);
    setTestCookie(ADMIN_ACTIVITY_COOKIE, `${Date.now()}.deadbeef`);
    await expect(requireRole("admin")).rejects.toBeInstanceOf(AdminIdleError);
  });

  it("named admin roles go through the same check", async () => {
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "finance_admin");
    actAs(admin);
    timerAt(45 * MIN);
    await expect(requireAdminRole("finance_admin")).rejects.toBeInstanceOf(AdminIdleError);
    timerAt(1 * MIN);
    await expect(requireAdminRole("finance_admin")).resolves.toMatchObject({ id: admin.id });
  });

  it("a shorter configured window applies", async () => {
    vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", "10");
    actAs(await makeUser("admin"));
    timerAt(11 * MIN);
    await expect(requireRole("admin")).rejects.toThrow(/timed out after 10 minutes/);
  });

  it("staff actions are not affected", async () => {
    actAs(await makeUser("staff"));
    await expect(requireRole("staff")).resolves.toBeTruthy();
  });

  it("with ADMIN_IDLE_TIMEOUT_MINUTES empty or 0 nothing changes", async () => {
    actAs(await makeUser("admin"));
    for (const off of ["", "0"]) {
      vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", off);
      await expect(requireRole("admin")).resolves.toBeTruthy(); // no timer cookie at all
    }
  });
});
