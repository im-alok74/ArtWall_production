import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, makeVenue, purgeTestData, q, RUN, tid } from "@/test/fixtures";
import { advanceExhibitionForm, reviewExhibitionForm, submitExhibitionForReview } from "@/features/exhibitions/review";

/**
 * A physical exhibition goes live only through venue review and a wall slot
 * (publishExhibition refuses it). These helpers drive that path for tests
 * that need a live physical show as their starting point.
 */

const IDLE = { status: "idle" } as never;
function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}

/** A WallOS slot under a betest_ venue (building > floor > zone > wall > slot). */
export async function makeWallSlot() {
  const venueId = await makeVenue();
  const b = tid("bldg"), f = tid("floor"), z = tid("zone"), w = tid("wall"), s = tid("slot");
  await q(`insert into buildings (id, venue_id, name) values ($1, $2, 'B')`, [b, venueId]);
  await q(`insert into floors (id, building_id, name) values ($1, $2, 'F')`, [f, b]);
  await q(`insert into rooms_zones (id, floor_id, name) values ($1, $2, 'Z')`, [z, f]);
  await q(`insert into walls (id, room_zone_id, name) values ($1, $2, 'W')`, [w, z]);
  await q(`insert into slots (id, wall_id, label) values ($1, $2, 'A1')`, [s, w]);
  return s;
}

/**
 * purgeTestData deletes venues but not the WallOS hierarchy under them (every
 * FK there is on delete restrict), so remove that first. Use as afterAll.
 */
export async function purgeWithWallSlots() {
  const like = `betest\\_${RUN}\\_%`;
  await q(`update exhibitions set wall_slot_id = null where wall_slot_id like $1 and kind = 'physical'`, [like]);
  await q(`delete from slots where id like $1`, [like]);
  await q(`delete from walls where id like $1`, [like]);
  await q(`delete from rooms_zones where id like $1`, [like]);
  await q(`delete from floors where id like $1`, [like]);
  await q(`delete from buildings where id like $1`, [like]);
  await purgeTestData();
}

/**
 * Submit a physical draft as `owner`, then approve, schedule on a fresh slot,
 * install, file the 'before' condition report and put it live as a curator admin. Leaves the session as `owner`.
 * Throws with the failing step's message if any step is refused.
 */
export async function goLiveThroughReview(id: string, owner: Parameters<typeof actAs>[0]) {
  actAs(owner);
  const submitted = await submitExhibitionForReview(id);
  if (!submitted.ok) throw new Error(`submit refused: ${submitted.error}`);

  const curator = await makeUser("admin");
  await grantTestAdminRole(curator.id, "curator_admin");
  actAs(curator);
  const slotId = await makeWallSlot();
  const steps: [string, Record<string, string>][] = [
    ["review", { exhibitionId: id, verdict: "approve" }],
    ["scheduled", { exhibitionId: id, to: "scheduled", slotId }],
    ["installing", { exhibitionId: id, to: "installing" }],
    ["published", { exhibitionId: id, to: "published" }],
  ];
  for (const [step, values] of steps) {
    // Going live needs a 'before' condition report (0124, Bible §40), which
    // wall staff file while the show is installing.
    if (step === "published") {
      await q(
        `insert into condition_reports (id, exhibition_id, stage, grade, reporter_id) values ($1, $2, 'before', 'good', $3)`,
        [tid("cr"), id, curator.id]
      );
    }
    const state = (step === "review"
      ? await reviewExhibitionForm(IDLE, form(values))
      : await advanceExhibitionForm(IDLE, form(values))) as { status: string; message?: string };
    if (state.status !== "ok") throw new Error(`${step} refused: ${state.message ?? state.status}`);
  }
  actAs(owner);
}
