import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, makeVenue, purgeTestData, q, RUN, tid } from "@/test/fixtures";
import { addArtworkToExhibition, createExhibition } from "@/features/exhibitions/actions";
import {
  advanceExhibitionForm,
  listExhibitionReviewQueue,
  reviewExhibitionForm,
  submitExhibitionForReview,
  withdrawExhibition,
} from "@/features/exhibitions/review";
import { fileConditionReport } from "@/features/physical-wall/actions/condition-reports";
import type { Result } from "@/features/physical-wall/action-state";

// makeSlot builds a WallOS hierarchy under a betest_ venue; purgeTestData
// deletes venues but not the buildings/floors/rooms/walls/slots under them
// (every FK there is on delete restrict), so remove those first.
afterAll(async () => {
  const like = `betest\\_${RUN}\\_%`;
  await q(`update exhibitions set wall_slot_id = null where wall_slot_id like $1 and kind = 'physical'`, [like]);
  await q(`delete from slots where id like $1`, [like]);
  await q(`delete from walls where id like $1`, [like]);
  await q(`delete from rooms_zones where id like $1`, [like]);
  await q(`delete from floors where id like $1`, [like]);
  await q(`delete from buildings where id like $1`, [like]);
  await purgeTestData();
});

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);
const IDLE = { status: "idle" } as never;
function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}
const dates = { startDate: "2032-02-01", endDate: "2032-02-28" };

async function eligibleArtwork(ownerId: string) {
  await q(`update "user" set identity_verified = true where id = $1`, [ownerId]);
  const art = await makeArtwork(ownerId);
  const tag = tid("tag");
  await q(`insert into art_tags (id, tag_uid) values ($1, $1)`, [tag]);
  await q(`update art_tags set artwork_id = $2, bound_at = now(), bound_by = $3 where id = $1`, [tag, art, ownerId]);
  const mint = tid("mint");
  await q(`insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status) values ($1, $2, $3, $1, 'pending')`, [mint, art, ownerId]);
  await q(`update mint_commitments set status = 'minted', token_id = '1', mint_tx_hash = '0xabc' where id = $1`, [mint]);
  return art;
}

async function makeSlot() {
  const venueId = await makeVenue();
  const b = tid("bldg"), f = tid("floor"), z = tid("zone"), w = tid("wall"), s = tid("slot");
  await q(`insert into buildings (id, venue_id, name) values ($1, $2, 'B')`, [b, venueId]);
  await q(`insert into floors (id, building_id, name) values ($1, $2, 'F')`, [f, b]);
  await q(`insert into rooms_zones (id, floor_id, name) values ($1, $2, 'Z')`, [z, f]);
  await q(`insert into walls (id, room_zone_id, name) values ($1, $2, 'W')`, [w, z]);
  await q(`insert into slots (id, wall_id, label) values ($1, $2, 'A1')`, [s, w]);
  return s;
}

async function statusOf(id: string) {
  const [r] = await q<{ status: string; wall_slot_id: string | null }>(`select status, wall_slot_id from exhibitions where id = $1`, [id]);
  return r;
}

describe("exhibition review path", () => {
  it("submit -> approve -> schedule on a slot -> installing -> live, with every move logged", async () => {
    const artist = await makeUser();
    const art = await eligibleArtwork(artist.id);
    const slot = await makeSlot();
    actAs(artist);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(id, art));
    data(await submitExhibitionForReview(id));
    expect((await statusOf(id)).status).toBe("submitted");

    const curator = await makeUser("admin");
    await grantTestAdminRole(curator.id, "curator_admin");
    actAs(curator);
    expect((await listExhibitionReviewQueue()).some((i) => i.id === id)).toBe(true);
    expect((await reviewExhibitionForm(IDLE, form({ exhibitionId: id, verdict: "approve" }))).status).toBe("ok");
    expect((await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "scheduled" }))).status).toBe("error");
    expect((await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "scheduled", slotId: slot }))).status).toBe("ok");
    expect(await statusOf(id)).toEqual({ status: "scheduled", wall_slot_id: slot });
    expect((await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "installing" }))).status).toBe("ok");
    // Bible §40: no going live before the 'before' condition report (0124).
    const early = await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "published" }));
    expect(early).toMatchObject({ status: "error" });
    expect((early as { message: string }).message).toMatch(/before' condition report/);
    expect((await statusOf(id)).status).toBe("installing");
    data(await fileConditionReport({ subjectType: "exhibition", subjectId: id, stage: "before", grade: "good" }));
    expect((await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "published" }))).status).toBe("ok");
    expect((await statusOf(id)).status).toBe("published");

    const [a] = await q<{ exhibition_status: string }>(`select exhibition_status from artworks where id = $1`, [art]);
    expect(a.exhibition_status).toBe("on_display");
    const log = await q<{ to_status: string }>(`select to_status from exhibition_transitions where exhibition_id = $1 order by id`, [id]);
    expect(log.map((r) => r.to_status)).toEqual(["draft", "submitted", "under_review", "approved", "scheduled", "installing", "published"]);
  });

  it("a second show cannot go installing on a slot that already has one", async () => {
    const artist = await makeUser();
    const slot = await makeSlot();
    const curator = await makeUser("admin");
    await grantTestAdminRole(curator.id, "curator_admin");
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const art = await eligibleArtwork(artist.id);
      actAs(artist);
      const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
      data(await addArtworkToExhibition(id, art));
      data(await submitExhibitionForReview(id));
      actAs(curator);
      await reviewExhibitionForm(IDLE, form({ exhibitionId: id, verdict: "approve" }));
      await advanceExhibitionForm(IDLE, form({ exhibitionId: id, to: "scheduled", slotId: slot }));
      ids.push(id);
    }
    expect((await advanceExhibitionForm(IDLE, form({ exhibitionId: ids[0], to: "installing" }))).status).toBe("ok");
    const second = await advanceExhibitionForm(IDLE, form({ exhibitionId: ids[1], to: "installing" }));
    expect(second).toMatchObject({ status: "error" });
    expect((second as { message: string }).message).toMatch(/already installing or live/);
  });

  it("changes requested -> artist resubmits; a note is required; withdraw works; ineligible works are refused", async () => {
    const artist = await makeUser();
    const art = await eligibleArtwork(artist.id);
    actAs(artist);
    const id = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(id, art));
    data(await submitExhibitionForReview(id));

    const curator = await makeUser("admin");
    await grantTestAdminRole(curator.id, "curator_admin");
    actAs(curator);
    expect((await reviewExhibitionForm(IDLE, form({ exhibitionId: id, verdict: "changes" }))).status).toBe("error");
    expect((await reviewExhibitionForm(IDLE, form({ exhibitionId: id, verdict: "changes", note: "Add dates on the label" }))).status).toBe("ok");
    expect((await statusOf(id)).status).toBe("changes_requested");

    actAs(artist);
    data(await submitExhibitionForReview(id));
    expect((await statusOf(id)).status).toBe("submitted");
    data(await withdrawExhibition(id));
    expect((await statusOf(id)).status).toBe("withdrawn");

    // An unbound, unanchored work in a physical show cannot be submitted.
    const plain = await makeArtwork(artist.id);
    const id2 = data(await createExhibition({ title: `betest ${tid("show")}`, ...dates }));
    data(await addArtworkToExhibition(id2, plain));
    expect(errorOf(await submitExhibitionForReview(id2))).toMatch(/not eligible to exhibit/);
  });

  it("only a curator admin can review", async () => {
    const artist = await makeUser();
    actAs(artist);
    expect((await reviewExhibitionForm(IDLE, form({ exhibitionId: "x", verdict: "approve" }))).status).toBe("error");
    expect(await listExhibitionReviewQueue()).toEqual([]);
  });
});
