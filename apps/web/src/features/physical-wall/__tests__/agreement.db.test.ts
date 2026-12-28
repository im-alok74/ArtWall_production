import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeBooking, makeSlots, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { previewAgreement, signAgreement } from "@/features/physical-wall/actions/agreement";

/**
 * The exhibition agreement's sale terms come from the open
 * commission_policy_versions row and each work's own royalty (Bible §A15,
 * §91, §A2), not from fixed text. Reported in the 2026-12-28 journey test:
 * the agreement said 15% commission and 4% + 1% resale while the artwork
 * page showed the policy's platform share.
 *
 * Same close-and-reopen pattern as escrow.db.test.ts: a known test split is
 * opened for each test and the previously open row is restored afterwards.
 */
describe("exhibition agreement reads the current commission policy", () => {
  let testPolicyId: string;
  let testVersion: number;
  let previousOpenId: string | null;

  beforeEach(async () => {
    const [open] = await q<{ id: string }>(
      `select id from commission_policy_versions where effective_to is null`
    );
    previousOpenId = open?.id ?? null;
    if (previousOpenId) {
      await q(`update commission_policy_versions set effective_to = now() where id = $1`, [previousOpenId]);
    }
    testPolicyId = tid("cpv");
    // 13.75% platform, 2.25% curator + 1% venue: figures no constant could match.
    const [row] = await q<{ version: number }>(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 1375, 8300, 225, 100, 0)
       returning version`,
      [testPolicyId]
    );
    testVersion = Number(row.version);
  });

  afterEach(async () => {
    await q(`update commission_policy_versions set effective_to = now() where id = $1 and effective_to is null`, [testPolicyId]);
    if (previousOpenId) {
      await q(`update commission_policy_versions set effective_to = null where id = $1`, [previousOpenId]);
    }
    actAs(null);
  });

  afterAll(purgeTestData);

  async function bookingWithWorks() {
    const artist = await makeUser("artist");
    const slots = await makeSlots(2);
    const bookingId = await makeBooking(artist.id, slots, { status: "paid", start: "2031-06-01" });

    // One work with its own approved royalty, one on the policy default.
    const own = await makeArtwork(artist.id, { title: "Monsoon Study" });
    const plain = await makeArtwork(artist.id, { title: "Dusk Study" });
    const requestId = tid("arr");
    await q(
      `insert into artwork_royalty_requests (id, artwork_id, requested_by, royalty_bps, reason, status, reviewed_at)
       values ($1, $2, $3, 725, 'test', 'approved', now())`,
      [requestId, own, artist.id]
    );
    await q(`insert into artwork_royalties (artwork_id, royalty_bps, request_id) values ($1, 725, $2)`, [own, requestId]);
    await q(`update pw_booking_slots set artwork_id = $3 where booking_id = $1 and slot_id = $2`, [bookingId, slots[0], own]);
    await q(`update pw_booking_slots set artwork_id = $3 where booking_id = $1 and slot_id = $2`, [bookingId, slots[1], plain]);

    return { artist, bookingId };
  }

  async function defaultRoyaltyBps() {
    const [row] = await q<{ rate_bps: number }>(
      `select rate_bps from commission_policies where kind = 'mint_royalty' and active order by created_at desc limit 1`
    );
    return Number(row.rate_bps);
  }

  it("preview carries the open policy row and each work's royalty", async () => {
    const { artist, bookingId } = await bookingWithWorks();
    actAs(artist);

    const result = await previewAgreement(bookingId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sale = result.facts.sale;
    expect(sale).not.toBeNull();
    expect(sale?.policyVersion).toBe(testVersion);
    expect(sale?.platformBps).toBe(1375);
    expect(sale?.curatorShareBps).toBe(325);
    expect(sale?.defaultRoyaltyBps).toBe(await defaultRoyaltyBps());
    expect(sale?.works).toEqual(
      expect.arrayContaining([
        { title: "Monsoon Study", royaltyBps: 725 },
        { title: "Dusk Study", royaltyBps: await defaultRoyaltyBps() },
      ])
    );
  });

  it("follows the policy when a new version opens", async () => {
    const { artist, bookingId } = await bookingWithWorks();
    actAs(artist);

    await q(`update commission_policy_versions set effective_to = now() where id = $1`, [testPolicyId]);
    const nextId = tid("cpv");
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 950, 9050, 0, 0, 0)`,
      [nextId]
    );
    try {
      const result = await previewAgreement(bookingId);
      expect(result.ok && result.facts.sale?.platformBps).toBe(950);
    } finally {
      await q(`update commission_policy_versions set effective_to = now() where id = $1`, [nextId]);
    }
  });

  it("stores the policy's figures in the signed text", async () => {
    const { artist, bookingId } = await bookingWithWorks();
    actAs(artist);

    const form = new FormData();
    form.set("bookingId", bookingId);
    form.set("agreed", "on");
    form.set("signedName", artist.name);
    const signed = await signAgreement({ status: "idle" } as never, form);
    expect(signed.status).toBe("ok");

    const [row] = await q<{ body: string; terms_version: string }>(
      `select body, terms_version from pw_agreements where booking_id = $1`,
      [bookingId]
    );
    expect(row.body).toContain("13.75% of the sale price");
    expect(row.body).toContain(`commission policy version ${testVersion}`);
    expect(row.body).toContain("Monsoon Study 7.25%");
    expect(row.body).not.toContain("15%");
    expect(row.body).not.toContain("1% to the platform");
  });

  it("refuses to sign when no commission policy is in force", async () => {
    const { artist, bookingId } = await bookingWithWorks();
    actAs(artist);
    await q(`update commission_policy_versions set effective_to = now() where id = $1`, [testPolicyId]);

    const form = new FormData();
    form.set("bookingId", bookingId);
    form.set("agreed", "on");
    form.set("signedName", artist.name);
    const signed = await signAgreement({ status: "idle" } as never, form);
    expect(signed.status).toBe("error");
    expect(await q(`select 1 from pw_agreements where booking_id = $1`, [bookingId])).toHaveLength(0);
  });
});
