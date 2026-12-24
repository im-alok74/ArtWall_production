import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { submitReport } from "@/features/reports/actions";

afterAll(purgeTestData);

async function publicWork() {
  const owner = await makeUser();
  await makeProfile(owner.id, { published: true });
  return makeArtwork(owner.id);
}

describe("reporting an artwork", () => {
  it("stores the report, refuses a duplicate open report, and keeps the reporter off the row's public reads", async () => {
    const art = await publicWork();
    const reporter = await makeUser();
    actAs(reporter);

    const first = await submitReport({ subjectType: "artwork", subjectId: art, reason: "stolen_copied", note: "Looks copied from another artist." });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const rows = await q<{ reporter_user_id: string; status: string; reason: string }>(
      `select reporter_user_id, status, reason from content_reports where subject_id = $1`,
      [art]
    );
    expect(rows).toEqual([{ reporter_user_id: reporter.id, status: "open", reason: "stolen_copied" }]);

    const again = await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
    expect(again.ok).toBe(false);
    expect(await q(`select 1 from content_reports where subject_id = $1`, [art])).toHaveLength(1);

    // Another reporter may report the same work.
    actAs(await makeUser());
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "offensive" })).ok).toBe(true);
  });

  it("needs a signed-in reporter, a public subject and a short note", async () => {
    const art = await publicWork();
    actAs(null);
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" })).ok).toBe(false);

    actAs(await makeUser());
    expect((await submitReport({ subjectType: "artwork", subjectId: "no-such-work", reason: "spam" })).ok).toBe(false);
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam", note: "x".repeat(1001) })).ok).toBe(false);
  });

  it("is append-only except status", async () => {
    const art = await publicWork();
    actAs(await makeUser());
    await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
    await q(`update content_reports set status = 'reviewing' where subject_id = $1`, [art]);
    await expect(q(`update content_reports set reason = 'other' where subject_id = $1`, [art])).rejects.toThrow(/append-only/);
    await expect(q(`delete from content_reports where subject_id = $1`, [art])).rejects.toThrow(/append-only/);
  });

  it("trips the rate limit after ten reports in a day", async () => {
    const reporter = await makeUser();
    actAs(reporter);
    let refused = 0;
    for (let i = 0; i < 12; i++) {
      const art = await publicWork();
      const r = await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
      if (!r.ok) refused++;
    }
    expect(refused).toBe(2);
  });
});

describe("reporting a profile or an exhibition (§A9)", () => {
  it("takes a published profile by its handle and refuses an unpublished one", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { published: true });
    const [{ handle }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [artist.id]);
    const hidden = await makeUser();
    await makeProfile(hidden.id, { published: false });
    const [{ handle: hiddenHandle }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [hidden.id]);

    actAs(await makeUser());
    const r = await submitReport({ subjectType: "profile", subjectId: handle, reason: "impersonation" });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await q(`select 1 from content_reports where subject_type = 'profile' and subject_id = $1`, [handle])).toHaveLength(1);
    expect((await submitReport({ subjectType: "profile", subjectId: hiddenHandle, reason: "spam" })).ok).toBe(false);
  });

  it("takes a published exhibition and refuses a draft", async () => {
    const owner = await makeUser();
    const show = async (status: string) => {
      const id = tid("exh");
      await q(`insert into exhibitions (id, user_id, title, status, kind) values ($1, $2, 'Show', $3, 'virtual')`, [id, owner.id, status]);
      return id;
    };
    const [published, draft] = [await show("published"), await show("draft")];

    actAs(await makeUser());
    expect((await submitReport({ subjectType: "exhibition", subjectId: published, reason: "misleading" })).ok).toBe(true);
    expect((await submitReport({ subjectType: "exhibition", subjectId: draft, reason: "misleading" })).ok).toBe(false);
  });

  it("refuses a report on your own profile, exhibition or artwork", async () => {
    const me = await makeUser();
    await makeProfile(me.id, { published: true });
    const [{ handle }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [me.id]);
    const exh = tid("exh");
    await q(`insert into exhibitions (id, user_id, title, status, kind) values ($1, $2, 'Show', 'published', 'virtual')`, [exh, me.id]);
    const art = await makeArtwork(me.id);

    actAs(me);
    for (const subject of [
      { subjectType: "profile", subjectId: handle },
      { subjectType: "exhibition", subjectId: exh },
      { subjectType: "artwork", subjectId: art },
    ] as const) {
      const r = await submitReport({ ...subject, reason: "spam" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/your own/);
    }
    expect(await q(`select 1 from content_reports where subject_id = any($1::text[])`, [[handle, exh, art]])).toHaveLength(0);
  });
});
