import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

import { retryChainWrite } from "@/features/blockchain-admin/actions/chain";
import ChainWritesPage from "@/app/physical-wall/admin/console/blockchain-admin/chain/page";
import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

// The client Retry button calls useRouter; the shared setup mock of next/navigation does not define it.
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), useRouter: () => ({ refresh: () => {} }) }));

/** The Chain writes console against a real database: the retry action and the page's own queries. */
describe("chain writes console", () => {
  const ids: string[] = [];
  async function seed(status: string, extra: { attempts?: number; lastError?: string; submittedMinAgo?: number } = {}) {
    const id = tid("cob");
    ids.push(id);
    await q(
      `insert into chain_outbox (id, idempotency_key, kind, payload, status, attempts, last_error, submitted_at)
       values ($1, $2, 'settlement', '{}'::jsonb, $3, $4, $5, ${extra.submittedMinAgo ? `now() - interval '${extra.submittedMinAgo} minutes'` : "null"})`,
      [id, `test:${id}`, status, extra.attempts ?? 0, extra.lastError ?? null],
    );
    return id;
  }
  afterAll(async () => {
    await q(`delete from chain_outbox where id = any($1::text[])`, [ids]);
    await purgeTestData();
  });

  it("only a Blockchain Admin can retry, and only a dead write", async () => {
    const dead = await seed("dead", { attempts: 8, lastError: "execution reverted: UnknownArtwork" });
    const pending = await seed("pending");

    const plain = await makeUser("admin"); // admin, but not the Blockchain role
    actAs(plain);
    expect((await retryChainWrite({ id: dead })).ok).toBe(false);

    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "blockchain_admin");
    actAs(admin);
    expect((await retryChainWrite({ id: "" })).ok).toBe(false); // input is validated
    expect(await retryChainWrite({ id: "nope" })).toMatchObject({ ok: false, error: expect.stringContaining("couldn't find") });
    expect(await retryChainWrite({ id: pending })).toMatchObject({ ok: false, error: expect.stringContaining("not dead") });

    expect((await retryChainWrite({ id: dead })).ok).toBe(true);
    const [row] = await q<{ status: string; attempts: number; last_error: string | null }>(`select status, attempts, last_error from chain_outbox where id = $1`, [dead]);
    expect(row).toEqual({ status: "pending", attempts: 0, last_error: null });
    expect(await retryChainWrite({ id: dead })).toMatchObject({ ok: false }); // already requeued: not twice

    const audit = await q<{ action: string; before: { lastError: string; attempts: number } }>(
      `select action, before from pw_audit_log where subject_id = $1 and action = 'chain_outbox.retried'`,
      [dead],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].before).toMatchObject({ attempts: 8, lastError: "execution reverted: UnknownArtwork" }); // the error survives in the audit log
  });

  it("the page runs its queries and shows each kind of row", async () => {
    const dead = await seed("dead", { attempts: 8, lastError: "reverted: SaleAlreadyDistributed" });
    await seed("pending", { attempts: 2, lastError: "rpc timeout" });
    await seed("submitted", { submittedMinAgo: 30 });
    await seed("confirmed");
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "blockchain_admin");
    actAs(admin);

    const html = renderToStaticMarkup(await ChainWritesPage());
    expect(html).toContain("Dead (needs you)");
    expect(html).toContain("reverted: SaleAlreadyDistributed");
    expect(html).toContain("rpc timeout");
    expect(html).toContain("stuck"); // the submitted row older than the requeue window
    expect(html).toContain("retrying");
    expect(html).toContain("Retry"); // button on the dead row
    void dead;
  });
});
