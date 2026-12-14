import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, q, tid } from "@/test/fixtures";
import { goLiveThroughReview, purgeWithWallSlots } from "@/test/review-path";
import { addArtworkToExhibition, createExhibition, getPublicExhibition, publishExhibition } from "@/features/exhibitions/actions";
import { bindTagToArtwork, unbindTag } from "@/features/art-tags/actions";
import { blockArtwork } from "@/features/physical-wall/actions/artwork-block";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeWithWallSlots);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const dates = { startDate: "2035-01-01", endDate: "2035-01-31" };

/** A tag bound to the artwork by `userId`, and a minted commitment: both halves of the physical gate. */
async function bindAndAnchor(art: string, userId: string) {
  const tag = tid("tag");
  await q(`insert into art_tags (id, tag_uid) values ($1, $1)`, [tag]);
  await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3, binding_status = 'bound' where id = $1`, [tag, art, userId]);
  const mint = tid("mint");
  await q(`insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status) values ($1, $2, $3, $1, 'pending')`, [mint, art, userId]);
  await q(`update mint_commitments set status = 'minted', token_id = '1', mint_tx_hash = '0xabc' where id = $1`, [mint]);
  return tag;
}

describe("unbinding a tag pauses live physical exhibitions", () => {
  it("pauses the physical show, records it, hides it publicly, and leaves a virtual show alone", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    const tag = await bindAndAnchor(art, owner.id);

    actAs(owner);
    const physical = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    const virtual = data(await createExhibition({ title: `betest ${tid("virt")}`, kind: "virtual", ...dates }));
    for (const id of [physical, virtual]) data(await addArtworkToExhibition(id, art));
    await goLiveThroughReview(physical, owner);
    data(await publishExhibition(virtual));
    expect(await getPublicExhibition(physical)).not.toBeNull();

    data(await unbindTag(tag));

    const status = async (id: string) => (await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]))[0].status;
    expect(await status(physical)).toBe("paused");
    expect(await status(virtual)).toBe("published");
    const moves = await q<{ from_status: string; to_status: string; actor_id: string }>(
      `select from_status, to_status, actor_id from exhibition_transitions where exhibition_id = $1 order by transitioned_at, id`,
      [physical]
    );
    expect(moves.slice(-1)).toEqual([{ from_status: "published", to_status: "paused", actor_id: owner.id }]);
    expect(await getPublicExhibition(physical)).toBeNull();
    expect(await getPublicExhibition(virtual)).not.toBeNull();
  });

  it("keeps the show live while another tag still binds the artwork", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const art = await makeArtwork(owner.id);
    const first = await bindAndAnchor(art, owner.id);
    const second = tid("tag");
    await q(`insert into art_tags (id, tag_uid) values ($1, $1)`, [second]);
    await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3, binding_status = 'bound' where id = $1`, [second, art, owner.id]);

    actAs(owner);
    const physical = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(physical, art));
    await goLiveThroughReview(physical, owner);

    data(await unbindTag(first));
    const [row] = await q<{ status: string }>(`select status from exhibitions where id = $1`, [physical]);
    expect(row.status).toBe("published");
  });

  it("re-pointing a tag pauses the old artwork's shows and leaves the new artwork's alone", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const artA = await makeArtwork(owner.id);
    const artB = await makeArtwork(owner.id);
    const tagA = await bindAndAnchor(artA, owner.id);
    await bindAndAnchor(artB, owner.id);

    actAs(owner);
    const showA = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    const showB = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(showA, artA));
    data(await addArtworkToExhibition(showB, artB));
    await goLiveThroughReview(showA, owner);
    await goLiveThroughReview(showB, owner);

    data(await bindTagToArtwork(tagA, artB));

    const status = async (id: string) => (await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]))[0].status;
    expect(await status(showA)).toBe("paused");
    expect(await status(showB)).toBe("published");
    const moves = await q<{ to_status: string }>(`select to_status from exhibition_transitions where exhibition_id = $1 order by id`, [showA]);
    expect(moves.map((m) => m.to_status).slice(-1)).toEqual(["paused"]);
  });

  it("blocking an artwork pauses its live physical shows, one audited transition each, and no other", async () => {
    const owner = await makeUser();
    await q(`update "user" set identity_verified = true where id = $1`, [owner.id]);
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork(owner.id);
    const other = await makeArtwork(owner.id);
    await bindAndAnchor(art, owner.id);
    await bindAndAnchor(other, owner.id);

    actAs(owner);
    const hit = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    const untouched = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(hit, art));
    data(await addArtworkToExhibition(untouched, other));
    await goLiveThroughReview(hit, owner);
    await goLiveThroughReview(untouched, owner);

    actAs(admin);
    data(await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "staff review of the report" }));

    const status = async (id: string) => (await q<{ status: string }>(`select status from exhibitions where id = $1`, [id]))[0].status;
    expect(await status(hit)).toBe("paused");
    expect(await status(untouched)).toBe("published");
    const moves = await q<{ from_status: string; to_status: string; actor_id: string }>(
      `select from_status, to_status, actor_id from exhibition_transitions where exhibition_id = $1 order by transitioned_at, id`,
      [hit]
    );
    expect(moves.slice(-1)).toEqual([{ from_status: "published", to_status: "paused", actor_id: admin.id }]);
  });
});
