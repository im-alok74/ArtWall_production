import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, q, tid } from "@/test/fixtures";
import { goLiveThroughReview, purgeWithWallSlots } from "@/test/review-path";
import { getSql } from "@/lib/db";
import { enqueueChainWrite, pgOutboxStore } from "@/features/blockchain/outbox-store";
import { addArtworkToExhibition, createExhibition, endExhibition, publishExhibition } from "@/features/exhibitions/actions";
import { advanceExhibitionForm, listExhibitionReviewQueue, requestExhibitionResume } from "@/features/exhibitions/review";
import type { Result } from "@/features/physical-wall/action-state";

/**
 * Bible §136: "Blockchain verify fails -> EXHIBITION PAUSED ... Both restored
 * -> REVIEW -> ACTIVE." A dead artwork registration in the chain outbox pauses
 * the artwork's live physical shows, and a paused show only goes live again
 * through review (migration 0123).
 */

const sql = getSql();
const query = (text: string, params: unknown[]) => sql.query(text, params);
const outboxKeys: string[] = [];

afterAll(async () => {
  await sql.query(`delete from chain_outbox where idempotency_key = any($1::text[])`, [outboxKeys]);
  await purgeWithWallSlots();
});

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const IDLE = { status: "idle" } as never;
const dates = { startDate: "2036-01-01", endDate: "2036-01-31" };

async function bindAndAnchor(art: string, userId: string) {
  const tag = tid("tag");
  await q(`insert into art_tags (id, tag_uid) values ($1, $1)`, [tag]);
  await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3, binding_status = 'bound' where id = $1`, [tag, art, userId]);
  const mint = tid("mint");
  await q(`insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status) values ($1, $2, $3, $1, 'pending')`, [mint, art, userId]);
  await q(`update mint_commitments set status = 'minted', token_id = '1', mint_tx_hash = '0xabc' where id = $1`, [mint]);
  return tag;
}

/** A verified owner, one eligible artwork, and a physical show with it that is live. */
async function liveShow() {
  const owner = await makeUser();
  await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
  const art = await makeArtwork(owner.id);
  const tag = await bindAndAnchor(art, owner.id);
  actAs(owner);
  const exh = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
  data(await addArtworkToExhibition(exh, art));
  await goLiveThroughReview(exh, owner);
  return { owner, art, tag, exh };
}

/** The artwork's on-chain registration is dead-lettered, as outbox-core does after its last attempt. */
async function failRegistration(artworkId: string) {
  const key = `${tid("reg")}:artwork`;
  outboxKeys.push(key);
  const id = await enqueueChainWrite(query, { idempotencyKey: key, kind: "artwork_register", payload: { artworkId } });
  await pgOutboxStore().markDead(id, 5, "tx 0xdead reverted");
}

const statusOf = async (id: string) => (await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]))[0].status;
const moves = (id: string) =>
  q<{ from_status: string; to_status: string; actor_id: string | null; note: string | null }>(
    `select from_status, to_status, actor_id, note from exhibition_transitions where exhibition_id = $1 order by id`,
    [id]
  );

async function curator() {
  const c = await makeUser("admin");
  await grantTestAdminRole(c.id, "curator_admin");
  return c;
}

function advance(exhibitionId: string, to: string) {
  const f = new FormData();
  f.set("exhibitionId", exhibitionId);
  f.set("to", to);
  return advanceExhibitionForm(IDLE, f) as Promise<{ status: string; message?: string }>;
}

describe("chain failure pauses a live physical exhibition (§136)", () => {
  it("a dead artwork registration pauses the physical show with a logged reason, and leaves a virtual show alone", async () => {
    const { owner, art, exh } = await liveShow();
    const virtual = data(await createExhibition({ title: `betest ${tid("virt")}`, kind: "virtual", ...dates }));
    data(await addArtworkToExhibition(virtual, art));
    data(await publishExhibition(virtual));
    expect(owner).toBeTruthy();

    await failRegistration(art);

    expect(await statusOf(exh)).toBe("paused");
    expect(await statusOf(virtual)).toBe("published");
    const [last] = (await moves(exh)).slice(-1);
    expect(last).toMatchObject({ from_status: "published", to_status: "paused", actor_id: null });
    expect(last.note).toMatch(/Blockchain verification failed: artwork_register write failed/);
  });

  it("a dead write of another kind pauses nothing", async () => {
    const { art, exh } = await liveShow();
    const key = `${tid("set")}:settlement`;
    outboxKeys.push(key);
    const id = await enqueueChainWrite(query, { idempotencyKey: key, kind: "settlement", payload: { artworkId: art } });
    await pgOutboxStore().markDead(id, 5, "reverted");
    expect(await statusOf(exh)).toBe("published");
  });
});

describe("paused -> review -> published (§136, 0123)", () => {
  it("cannot go straight back to live; the owner asks once the proof is restored, and a curator approves", async () => {
    const { owner, art, tag, exh } = await liveShow();
    await failRegistration(art);
    expect(await statusOf(exh)).toBe("paused");

    // The direct shortcut is gone.
    actAs(await curator());
    expect((await advance(exh, "published")).status).toBe("error");
    expect(await statusOf(exh)).toBe("paused");

    // While the binding is broken the owner cannot even reach the queue.
    await q(`update art_tags set artwork_id = null, bound_at = null where id = $1`, [tag]);
    actAs(owner);
    const refused = await requestExhibitionResume(exh);
    expect(refused.ok).toBe(false);
    expect(await statusOf(exh)).toBe("paused");

    // Restored: owner asks, the show waits in the review queue.
    await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3 where id = $1`, [tag, art, owner.id]);
    data(await requestExhibitionResume(exh));
    expect(await statusOf(exh)).toBe("review");

    const reviewer = await curator();
    actAs(reviewer);
    expect((await listExhibitionReviewQueue()).find((i) => i.id === exh)?.status).toBe("review");
    expect(await advance(exh, "published")).toMatchObject({ status: "ok" });
    expect(await statusOf(exh)).toBe("published");

    const tail = (await moves(exh)).slice(-3).map((m) => [m.from_status, m.to_status, m.actor_id]);
    expect(tail).toEqual([
      ["published", "paused", null],
      ["paused", "review", owner.id],
      ["review", "published", reviewer.id],
    ]);
  });

  it("a new chain failure while in review sends the show back to paused", async () => {
    const { owner, art, exh } = await liveShow();
    await failRegistration(art);
    actAs(owner);
    data(await requestExhibitionResume(exh));
    expect(await statusOf(exh)).toBe("review");

    await failRegistration(art);
    expect(await statusOf(exh)).toBe("paused");
    const [last] = (await moves(exh)).slice(-1);
    expect(last).toMatchObject({ from_status: "review", to_status: "paused" });
  });

  it("only the owner can ask, and a show in review can still be ended", async () => {
    const { owner, art, exh } = await liveShow();
    await failRegistration(art);
    actAs(await makeUser());
    expect((await requestExhibitionResume(exh)).ok).toBe(false);

    actAs(owner);
    data(await requestExhibitionResume(exh));
    data(await endExhibition(exh));
    expect(await statusOf(exh)).toBe("ended");
  });
});
