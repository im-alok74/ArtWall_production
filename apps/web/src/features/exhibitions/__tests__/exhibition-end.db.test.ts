import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, q, tid } from "@/test/fixtures";
import { goLiveThroughReview, purgeWithWallSlots } from "@/test/review-path";
import {
  addArtworkToExhibition,
  createExhibition,
  endExhibition,
  publishExhibition,
} from "@/features/exhibitions/actions";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeWithWallSlots);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);
const complete = { startDate: "2032-01-01", endDate: "2032-01-31" };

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

async function exhibitionStatusOf(art: string) {
  const [row] = await q<{ exhibition_status: string }>(`select exhibition_status from artworks where id = $1`, [art]);
  return row.exhibition_status;
}

describe("virtual exhibition from the studio", () => {
  it("publishes without binding or blockchain when kind is virtual", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete, kind: "virtual" }));
    data(await addArtworkToExhibition(id, art));
    expect(data(await publishExhibition(id)).status).toBe("published");
    // A virtual show takes nothing off sale.
    expect(await exhibitionStatusOf(art)).toBe("not_exhibited");
  });
});

describe("endExhibition", () => {
  it("ends a live physical show, returns its works and logs both transitions", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    data(await addArtworkToExhibition(id, art));
    await goLiveThroughReview(id, owner);
    expect(await exhibitionStatusOf(art)).toBe("on_display");

    const ended = data(await endExhibition(id));
    expect(ended).toMatchObject({ status: "ended", returned: 1 });
    expect(await exhibitionStatusOf(art)).toBe("returned");

    const log = await q<{ from_status: string; to_status: string }>(
      `select from_status, to_status from exhibition_transitions where exhibition_id = $1 order by id`,
      [id]
    );
    expect(log.map((r) => `${r.from_status}->${r.to_status}`)).toEqual([
      "null->draft",
      "draft->submitted",
      "submitted->under_review",
      "under_review->approved",
      "approved->scheduled",
      "scheduled->installing",
      "installing->published",
      "published->ending",
      "ending->ended",
    ]);
  });

  it("keeps a work on display while another live physical show still holds it", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);
    actAs(owner);
    const first = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    const second = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    for (const id of [first, second]) {
      data(await addArtworkToExhibition(id, art));
      await goLiveThroughReview(id, owner);
    }
    expect(data(await endExhibition(first)).returned).toBe(0);
    expect(await exhibitionStatusOf(art)).toBe("on_display");
    expect(data(await endExhibition(second)).returned).toBe(1);
    expect(await exhibitionStatusOf(art)).toBe("returned");
  });

  it("refuses someone else's show and a draft", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    actAs(owner);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...complete }));
    expect(errorOf(await endExhibition(id))).toMatch(/not live/);
    actAs(stranger);
    expect(errorOf(await endExhibition(id))).toMatch(/not yours|not live/);
  });
});
