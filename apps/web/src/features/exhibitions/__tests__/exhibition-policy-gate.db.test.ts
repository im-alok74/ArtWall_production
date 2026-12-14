import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, q, tid } from "@/test/fixtures";
import { goLiveThroughReview, purgeWithWallSlots } from "@/test/review-path";
import { pool } from "@/lib/db/index";
import { addArtworkToExhibition, createExhibition, publishExhibition } from "@/features/exhibitions/actions";
import { submitExhibitionForReview } from "@/features/exhibitions/review";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeWithWallSlots);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

const complete = { startDate: "2032-01-01", endDate: "2032-01-31" };

/** A bound tag and a minted commitment: the artwork's own half of the gate. */
async function bindAndAnchor(art: string, userId: string) {
  const tag = tid("tag");
  await q(`insert into art_tags (id, tag_uid) values ($1, $1)`, [tag]);
  await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3 where id = $1`, [tag, art, userId]);
  const mint = tid("mint");
  await q(`insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status) values ($1, $2, $3, $1, 'pending')`, [
    mint,
    art,
    userId,
  ]);
  await q(`update mint_commitments set status = 'minted', token_id = '1', mint_tx_hash = '0xabc' where id = $1`, [mint]);
}

/**
 * BE-3.03/BE-3.04/BE-3.05: a physical show must not go forward when a member
 * artwork has no physical binding and no blockchain anchor (the exact example
 * BE-3.03's task text asks for), and may once both are real. The gate runs
 * where a physical show enters the venue review path (submit), and again at
 * go-live; direct publish is for online shows only.
 */
describe("exhibition policy gate on the physical path (BE-3.03/3.04/3.05)", () => {
  it("rejects submit when a member artwork has no physical binding and no blockchain anchor", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));

    const err = errorOf(await submitExhibitionForReview(id));
    expect(err).toMatch(/not eligible to exhibit/);
    expect(err).toMatch(/PHYSICAL_BINDING_NOT_VERIFIED/);
    expect(err).toMatch(/BLOCKCHAIN_NOT_ANCHORED/);

    const logged = await q<{ allowed: boolean; reasons: string[] }>(
      `select allowed, reasons from policy_decisions where gate = 'canExhibit' and subject_id = $1 order by decided_at desc limit 1`,
      [art]
    );
    expect(logged[0]?.allowed).toBe(false);

    // The exhibition itself must stay draft — a rejected member artwork
    // blocks the whole show, not just that one artwork.
    const [row] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]);
    expect(row.status).toBe("draft");
  });

  it("rejects a bound and anchored artwork while its artist is not identity verified", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));

    expect(errorOf(await submitExhibitionForReview(id))).toMatch(/IDENTITY_NOT_VERIFIED/);
  });

  it("refuses to publish a physical show directly, even a fully eligible one, and leaves it a draft", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));

    expect(errorOf(await publishExhibition(id))).toMatch(/goes live through venue review/);
    const admin = await makeUser("admin");
    actAs(admin);
    expect(errorOf(await publishExhibition(id))).toMatch(/goes live through venue review/);

    const [row] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]);
    expect(row.status).toBe("draft");
    const [artRow] = await q<{ exhibition_status: string }>(`select exhibition_status from artworks where id = $1`, [art]);
    expect(artRow.exhibition_status).toBe("not_exhibited");
  });

  it("lets an eligible show go live through review; writes the exhibition_status domain + every transition", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);

    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));
    await goLiveThroughReview(id, owner);

    const [artRow] = await q<{ exhibition_status: string }>(`select exhibition_status from artworks where id = $1`, [art]);
    expect(artRow.exhibition_status).toBe("on_display");

    // BE-3.08: an audit entry per transition, not just the final state.
    const transitions = await q<{ to_status: string }>(
      `select to_status from exhibition_transitions where exhibition_id = $1 order by id`,
      [id]
    );
    expect(transitions.map((t) => t.to_status)).toEqual([
      "draft",
      "submitted",
      "under_review",
      "approved",
      "scheduled",
      "installing",
      "published",
    ]);
  });
});

/** A published physical show holding one fully eligible work. */
async function publishedShow() {
  const owner = await makeUser();
  await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
  const first = await makeArtwork(owner.id);
  await bindAndAnchor(first, owner.id);
  actAs(owner);
  const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
  data(await addArtworkToExhibition(id, first));
  await goLiveThroughReview(id, owner);
  return { owner, id, first };
}

const members = async (id: string) =>
  (await q<{ artwork_id: string }>(`select artwork_id from exhibition_artworks where exhibition_id = $1`, [id])).map(
    (r) => r.artwork_id
  );

describe("adding to a published physical exhibition", () => {
  it("refuses a work that does not clear the exhibition gate, and logs the decision", async () => {
    const { owner, id, first } = await publishedShow();
    const late = await makeArtwork(owner.id);

    const err = errorOf(await addArtworkToExhibition(id, late));
    expect(err).toMatch(/not eligible to exhibit/);
    expect(err).toMatch(/PHYSICAL_BINDING_NOT_VERIFIED/);
    expect(await members(id)).toEqual([first]);

    const logged = await q<{ allowed: boolean }>(
      `select allowed from policy_decisions where gate = 'canExhibit' and subject_id = $1`,
      [late]
    );
    expect(logged).toEqual([{ allowed: false }]);
  });

  it("accepts an eligible work and marks it on display", async () => {
    const { owner, id, first } = await publishedShow();
    const late = await makeArtwork(owner.id);
    await bindAndAnchor(late, owner.id);

    data(await addArtworkToExhibition(id, late));
    expect((await members(id)).sort()).toEqual([first, late].sort());
    const [row] = await q<{ exhibition_status: string }>(`select exhibition_status from artworks where id = $1`, [late]);
    expect(row.exhibition_status).toBe("on_display");
  });

  it("gates an add that overlaps the publish itself", async () => {
    const owner = await makeUser();
    const late = await makeArtwork(owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));

    // Stand in for a publish still in flight: row locked, new status uncommitted.
    const client = await pool.connect();
    let pending: Promise<Result>;
    try {
      await client.query("begin");
      await client.query(`update exhibitions set status = 'published' where id = $1`, [id]);
      pending = addArtworkToExhibition(id, late);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await client.query("commit");
    } finally {
      client.release();
    }

    expect(errorOf(await pending)).toMatch(/not eligible to exhibit/);
    expect(await members(id)).toEqual([]);
  });
});

/**
 * 0079: the physical gate (Bible rules 17-18) applies to a PHYSICAL
 * exhibition only. A virtual one occupies no wall slot — nothing ships,
 * nothing is installed, no QR is bound — so requiring a physical binding
 * would make the 3D building unusable for the works it exists to show
 * (§15/§53).
 *
 * The first test above already proves the physical half: the SAME unbound,
 * unanchored artwork is refused on the physical path. These prove the virtual half lets it
 * through, and that nothing else was loosened along with it.
 */
describe("virtual exhibitions are not gated on binding + blockchain (0079)", () => {
  it("publishes with an artwork that has neither binding nor blockchain anchor", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(owner);
    const id = data(
      await createExhibition({ title: `betest ${tid("virt")}`, kind: "virtual", ...complete })
    );
    data(await addArtworkToExhibition(id, art));

    const published = data(await publishExhibition(id));
    expect(published.status).toBe("published");

    // No canExhibit decision is logged, because the gate never ran.
    const logged = await q<{ n: string }>(
      `select count(*) as n from policy_decisions where gate = 'canExhibit' and subject_id = $1`,
      [art]
    );
    expect(Number(logged[0].n)).toBe(0);
  });

  it("still enforces the non-policy preconditions (dates, at least one artwork)", async () => {
    const owner = await makeUser();
    actAs(owner);
    const id = data(
      await createExhibition({ title: `betest ${tid("virt")}`, kind: "virtual", ...complete })
    );

    // Skipping the trust gate must not skip "an exhibition needs artworks".
    expect(errorOf(await publishExhibition(id))).toMatch(/at least one artwork/);
  });

  it("defaults to physical, so an existing caller that names no kind stays gated", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("dflt")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));

    expect(errorOf(await publishExhibition(id))).toMatch(/goes live through venue review/);
    expect(errorOf(await submitExhibitionForReview(id))).toMatch(/not eligible to exhibit/);
  });

  it("refuses to attach a wall slot to a virtual exhibition (DB CHECK)", async () => {
    const owner = await makeUser();
    actAs(owner);
    const id = data(
      await createExhibition({ title: `betest ${tid("virt")}`, kind: "virtual", ...complete })
    );

    // A virtual show has no physical slot, ever — enforced in the database,
    // not only in the write path that happens to exist today.
    await expect(
      q(`update exhibitions set wall_slot_id = 'any-slot' where id = $1`, [id])
    ).rejects.toThrow(/exhibitions_virtual_has_no_slot/);
  });
});
