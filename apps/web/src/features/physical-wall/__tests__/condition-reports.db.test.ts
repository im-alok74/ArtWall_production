import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestVenueRole, makeArtwork, makeBooking, makeSlots, makeUser, q, tid } from "@/test/fixtures";
import { makeWallSlot, purgeWithWallSlots } from "@/test/review-path";
import { fileConditionReport, listConditionReports } from "@/features/physical-wall/actions/condition-reports";
import type { Result } from "@/features/physical-wall/action-state";

/**
 * Condition reports (migration 0124, Bible §87, §69 invariant 8): before and
 * after, on an exhibition or a booking, append-only in the database.
 */

afterAll(purgeWithWallSlots);

const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);
function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function makeShow(kind: "physical" | "virtual" = "physical") {
  const owner = await makeUser();
  const art = await makeArtwork(owner.id);
  const slot = kind === "physical" ? await makeWallSlot() : null;
  const exh = tid("exh");
  await q(
    `insert into exhibitions (id, user_id, title, status, kind, wall_slot_id, start_date, end_date)
     values ($1, $2, 'betest show', 'installing', $3, $4, '2037-01-01', '2037-01-31')`,
    [exh, owner.id, kind, slot]
  );
  await q(`insert into exhibition_artworks (exhibition_id, artwork_id, display_order) values ($1, $2, 0)`, [exh, art]);
  let venueId = "";
  if (slot) {
    const [venue] = await q<{ venue_id: string }>(
      `select b.venue_id from slots s join walls w on w.id = s.wall_id join rooms_zones z on z.id = w.room_zone_id
       join floors f on f.id = z.floor_id join buildings b on b.id = f.building_id where s.id = $1`,
      [slot]
    );
    venueId = venue.venue_id;
  }
  return { owner, art, exh, venueId };
}

describe("condition_reports table (0124)", () => {
  it("is append-only: no edit, no delete", async () => {
    const { exh } = await makeShow();
    const id = tid("cr");
    await q(`insert into condition_reports (id, exhibition_id, stage, grade) values ($1, $2, 'before', 'good')`, [id, exh]);
    // UPDATE of anything but the two clearable columns is not even granted;
    // the trigger is the second line if a grant ever comes back.
    await expect(q(`update condition_reports set grade = 'excellent' where id = $1`, [id])).rejects.toThrow(
      /append-only|permission denied/
    );
    await expect(q(`delete from condition_reports where id = $1`, [id])).rejects.toThrow(/append-only/);
    const [row] = await q<{ grade: string }>(`select grade from condition_reports where id = $1`, [id]);
    expect(row.grade).toBe("good");
  });

  it("only the reporter and artwork may be cleared, which is what erasure needs", async () => {
    const { exh, art } = await makeShow();
    const staff = await makeUser("staff");
    const id = tid("cr");
    await q(
      `insert into condition_reports (id, exhibition_id, artwork_id, stage, grade, reporter_id)
       values ($1, $2, $3, 'before', 'fair', $4)`,
      [id, exh, art, staff.id]
    );
    await q(`update condition_reports set reporter_id = null where id = $1`, [id]);
    await expect(q(`update condition_reports set reporter_id = $2 where id = $1`, [id, staff.id])).rejects.toThrow(/append-only/);
  });

  it("needs exactly one subject, a known stage and grade, and notes when damaged", async () => {
    const { exh } = await makeShow();
    const insert = (sql: string, vals: unknown[]) => q(sql, vals);
    await expect(
      insert(`insert into condition_reports (id, stage, grade) values ($1, 'before', 'good')`, [tid("cr")])
    ).rejects.toThrow(/condition_reports_one_subject/);
    await expect(
      insert(`insert into condition_reports (id, exhibition_id, stage, grade) values ($1, $2, 'during', 'good')`, [tid("cr"), exh])
    ).rejects.toThrow(/stage_check/);
    await expect(
      insert(`insert into condition_reports (id, exhibition_id, stage, grade) values ($1, $2, 'before', 'mint')`, [tid("cr"), exh])
    ).rejects.toThrow(/grade_check/);
    await expect(
      insert(`insert into condition_reports (id, exhibition_id, stage, grade) values ($1, $2, 'after', 'damaged')`, [tid("cr"), exh])
    ).rejects.toThrow(/damaged_has_notes/);
  });
});

describe("fileConditionReport", () => {
  it("wall staff file before and after on a booking, each one audited, newest listed first", async () => {
    const artist = await makeUser();
    const art = await makeArtwork(artist.id);
    const slots = await makeSlots(1);
    const bk = await makeBooking(artist.id, slots, { status: "paid" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art]);
    const staff = await makeUser("staff");
    actAs(staff);

    data(await fileConditionReport({ subjectType: "booking", subjectId: bk, stage: "before", grade: "excellent", artworkId: art }));
    data(
      await fileConditionReport({
        subjectType: "booking",
        subjectId: bk,
        stage: "after",
        grade: "damaged",
        notes: "Corner of the frame chipped",
        photoPublicIds: ["artwall/condition/betest-corner"],
      })
    );

    const reports = await listConditionReports("booking", bk);
    expect(reports.map((r) => [r.stage, r.grade])).toEqual([
      ["after", "damaged"],
      ["before", "excellent"],
    ]);
    expect(reports[0].photoPublicIds).toEqual(["artwall/condition/betest-corner"]);
    expect(reports[1].artworkTitle).toBeTruthy();
    const audit = await q(`select 1 from pw_audit_log where action = 'condition.report-filed' and subject_id = $1`, [bk]);
    expect(audit).toHaveLength(2);
  });

  it("refuses an artist, a damaged grade with no notes, a foreign photo and an artwork not on the booking", async () => {
    const artist = await makeUser();
    const slots = await makeSlots(1);
    const bk = await makeBooking(artist.id, slots, { status: "paid" });
    const stranger = await makeArtwork(artist.id);

    actAs(artist);
    expect((await fileConditionReport({ subjectType: "booking", subjectId: bk, stage: "before", grade: "good" })).ok).toBe(false);
    expect(await listConditionReports("booking", bk)).toEqual([]);

    actAs(await makeUser("staff"));
    expect(
      errorOf(await fileConditionReport({ subjectType: "booking", subjectId: bk, stage: "after", grade: "damaged" }))
    ).toMatch(/damaged/);
    expect(
      errorOf(
        await fileConditionReport({
          subjectType: "booking",
          subjectId: bk,
          stage: "before",
          grade: "good",
          photoPublicIds: ["someone/else"],
        })
      )
    ).toMatch(/condition-report upload/);
    expect(
      errorOf(
        await fileConditionReport({ subjectType: "booking", subjectId: bk, stage: "before", grade: "good", artworkId: stranger })
      )
    ).toMatch(/not on this booking/);
    expect(await q(`select 1 from condition_reports where booking_id = $1`, [bk])).toHaveLength(0);
  });

  it("the Wall Manager of the show's venue may file on it; another venue's may not", async () => {
    const { exh, venueId } = await makeShow();
    const other = await makeShow();
    const manager = await makeUser();
    await grantTestVenueRole(manager.id, venueId, "wall_manager");
    actAs(manager);

    data(await fileConditionReport({ subjectType: "exhibition", subjectId: exh, stage: "before", grade: "good" }));
    expect(
      (await fileConditionReport({ subjectType: "exhibition", subjectId: other.exh, stage: "before", grade: "good" })).ok
    ).toBe(false);
    expect((await listConditionReports("exhibition", exh)).map((r) => r.stage)).toEqual(["before"]);
  });

  it("an online exhibition has nothing physical to report on", async () => {
    const { exh } = await makeShow("virtual");
    actAs(await makeUser("staff"));
    expect(
      errorOf(await fileConditionReport({ subjectType: "exhibition", subjectId: exh, stage: "before", grade: "good" }))
    ).toMatch(/online exhibition/);
  });
});
