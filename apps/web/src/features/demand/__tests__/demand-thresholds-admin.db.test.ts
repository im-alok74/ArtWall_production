import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, makeVenue, purgeTestData, q } from "@/test/fixtures";
import {
  deleteDemandThreshold,
  getDemandThresholdSettings,
  saveDemandThreshold,
  setDemandTriggeredSale,
} from "@/features/demand/actions";
import { runDemandAggregation } from "@/features/demand/aggregate";
import { DEFAULT_THRESHOLD_ID } from "@/features/demand/thresholds";

/**
 * The admin screen's writes for the demand-triggered sale (Patent Cluster 2):
 * per-scope thresholds (0127) and the on/off switch (0131). Other suites read
 * the default threshold and the switch, so everything is put back afterwards.
 */
const created: string[] = [];

afterAll(async () => {
  if (created.length) await q(`delete from demand_thresholds where id = any($1)`, [created]);
  await q(`update demand_thresholds set threshold = 40 where id = $1`, [DEFAULT_THRESHOLD_ID]);
  await q(`update demand_sale_settings set triggered_sale_enabled = false, changed_by = null where id = 1`);
  await purgeTestData();
});

const justification = "baseline from the pilot venue";

async function analyticsAdmin() {
  const admin = await makeUser("admin");
  await grantTestAdminRole(admin.id, "analytics_admin");
  return admin;
}

/** `n` fresh NFC taps: 5 x 1.0 each under the 0125/0129 defaults. */
async function taps(artworkId: string, n: number) {
  for (let i = 0; i < n; i++) {
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'nfc_tap', 5, 1)`, [artworkId]);
  }
}

async function exhibitedWork(category: string | null = null) {
  const owner = await makeUser();
  const art = await makeArtwork(owner.id, { category, pricePaise: 500_000 });
  await q(`update artworks set exhibition_status = 'on_display', status = 'available' where id = $1`, [art]);
  return art;
}

async function crossedAt(artworkId: string) {
  const [row] = await q<{ threshold_crossed_at: Date | null }>(
    `select threshold_crossed_at from demand_aggregates where artwork_id = $1`,
    [artworkId]
  );
  return row?.threshold_crossed_at ?? null;
}

async function auditFor(action: string, subjectId: string) {
  return q<{ justification: string; before: unknown; after: unknown }>(
    `select justification, before, after from pw_audit_log where action = $1 and subject_id = $2 order by id`,
    [action, subjectId]
  );
}

describe("demand-triggered sale admin (thresholds and switch)", () => {
  it("only an analytics admin (or super admin) can read or change anything", async () => {
    const artist = await makeUser();
    const plainAdmin = await makeUser("admin");
    const [before] = await q<{ n: number }>(`select count(*)::int as n from demand_thresholds`);
    for (const who of [artist, plainAdmin]) {
      actAs(who);
      const settings = await getDemandThresholdSettings();
      expect(settings.thresholds).toEqual([]);
      expect((await saveDemandThreshold({ artForm: "textile", threshold: 80, justification })).ok).toBe(false);
      expect((await deleteDemandThreshold({ id: DEFAULT_THRESHOLD_ID, justification })).ok).toBe(false);
      expect((await setDemandTriggeredSale({ enabled: true, justification })).ok).toBe(false);
    }
    const [after] = await q<{ n: number }>(`select count(*)::int as n from demand_thresholds`);
    expect(after.n).toBe(before.n);
    const [sw] = await q<{ enabled: boolean }>(`select triggered_sale_enabled as enabled from demand_sale_settings where id = 1`);
    expect(sw.enabled).toBe(false);
  });

  it("shows the default threshold and the switch, off by default (0131)", async () => {
    actAs(await analyticsAdmin());
    const settings = await getDemandThresholdSettings();
    const def = settings.thresholds.find((t) => t.id === DEFAULT_THRESHOLD_ID);
    expect(def).toMatchObject({ venueId: null, artForm: null, threshold: 40 });
    expect(settings.switchOn).toBe(false);
    // The db suite runs with DEMAND_TRIGGERED_SALE_ENABLED=true.
    expect(settings.deploymentGateOn).toBe(true);
  });

  it("adds, updates and removes a scoped threshold, audited, and the job follows it", async () => {
    actAs(await analyticsAdmin());

    // Bad input never reaches the table.
    for (const bad of [
      { artForm: "textile", threshold: 0, justification },
      { artForm: "textile", threshold: 10_001, justification },
      { artForm: "textile", threshold: 12.5, justification },
      { artForm: "pottery", threshold: 80, justification },
      { artForm: "textile", threshold: 80, justification: "no" },
      { venueId: "venue_that_is_not_there", threshold: 80, justification },
    ]) {
      expect((await saveDemandThreshold(bad)).ok).toBe(false);
    }

    const first = await saveDemandThreshold({ artForm: "textile", threshold: 1000, note: "hard to sell", justification });
    if (!first.ok) throw new Error(first.error);
    created.push(first.data.id);
    expect(first.data.created).toBe(true);
    const textile = await exhibitedWork("textile");
    const [resolved] = await q<{ t: number }>(`select demand_threshold_for($1) as t`, [textile]);
    expect(resolved.t).toBe(1000);

    // The same value again is a no-op, refused; a new value updates the same row.
    expect((await saveDemandThreshold({ artForm: "textile", threshold: 1000, note: "hard to sell", justification })).ok).toBe(false);
    const second = await saveDemandThreshold({ artForm: "textile", threshold: 900, justification });
    if (!second.ok) throw new Error(second.error);
    expect(second.data).toEqual({ id: first.data.id, created: false });

    const [createAudit] = await auditFor("demand.threshold.create", first.data.id);
    expect(createAudit.justification).toBe(justification);
    expect(createAudit.after).toMatchObject({ artForm: "textile", threshold: 1000 });
    const [updateAudit] = await auditFor("demand.threshold.update", first.data.id);
    expect(updateAudit.before).toMatchObject({ threshold: 1000 });
    expect(updateAudit.after).toMatchObject({ threshold: 900 });

    // 45 points is under 900, so the job leaves the textile work closed.
    await taps(textile, 9);
    await runDemandAggregation({ triggeredSale: true });
    expect(await crossedAt(textile)).toBeNull();

    // Removing it falls back to the 40-point default, and the work opens.
    const removed = await deleteDemandThreshold({ id: first.data.id, justification });
    expect(removed.ok).toBe(true);
    expect(await auditFor("demand.threshold.delete", first.data.id)).toHaveLength(1);
    await runDemandAggregation({ triggeredSale: true });
    expect(await crossedAt(textile)).not.toBeNull();
    expect((await deleteDemandThreshold({ id: first.data.id, justification })).ok).toBe(false);
  });

  it("scopes a threshold to a venue, and never removes the platform default", async () => {
    actAs(await analyticsAdmin());
    const venueId = await makeVenue();
    const saved = await saveDemandThreshold({ venueId, artForm: "painting", threshold: 120, justification });
    if (!saved.ok) throw new Error(saved.error);
    created.push(saved.data.id);
    const listed = (await getDemandThresholdSettings()).thresholds.find((t) => t.id === saved.data.id);
    expect(listed).toMatchObject({ venueId, artForm: "painting", threshold: 120 });
    expect(listed?.venueName).toMatch(/^Venue /);

    const refused = await deleteDemandThreshold({ id: DEFAULT_THRESHOLD_ID, justification });
    expect(refused).toEqual({ ok: false, error: "The platform default cannot be removed. Change its value instead." });

    const changed = await saveDemandThreshold({ venueId: "", artForm: "", threshold: 55, justification });
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.data).toEqual({ id: DEFAULT_THRESHOLD_ID, created: false });
    const [row] = await q<{ threshold: number }>(`select threshold from demand_thresholds where id = $1`, [DEFAULT_THRESHOLD_ID]);
    expect(row.threshold).toBe(55);
    await q(`update demand_thresholds set threshold = 40 where id = $1`, [DEFAULT_THRESHOLD_ID]);
  });

  it("the switch gates the scheduled job's triggers and is audited", async () => {
    const admin = await analyticsAdmin();
    actAs(admin);

    // Off (the default): the scheduled run, which reads the switch, opens nothing.
    const early = await exhibitedWork();
    await taps(early, 9); // 45 >= 40
    await runDemandAggregation();
    expect(await crossedAt(early)).toBeNull();

    const on = await setDemandTriggeredSale({ enabled: true, justification });
    expect(on).toEqual({ ok: true, data: { enabled: true } });
    expect((await setDemandTriggeredSale({ enabled: true, justification })).ok).toBe(false);
    expect((await getDemandThresholdSettings()).switchOn).toBe(true);
    await runDemandAggregation();
    expect(await crossedAt(early)).not.toBeNull();

    // Off again: no new trigger, and the sale that opened stays open.
    expect((await setDemandTriggeredSale({ enabled: false, justification })).ok).toBe(true);
    const late = await exhibitedWork();
    await taps(late, 9);
    await runDemandAggregation();
    expect(await crossedAt(late)).toBeNull();
    expect(await crossedAt(early)).not.toBeNull();

    const audits = await q<{ action: string; actor_id: string; justification: string }>(
      `select action, actor_id, justification from pw_audit_log
       where subject_type = 'demand_sale_settings' and actor_id = $1 order by id`,
      [admin.id]
    );
    expect(audits.map((a) => a.action)).toEqual(["demand.triggered_sale.enabled", "demand.triggered_sale.disabled"]);
    expect(audits.every((a) => a.justification === justification)).toBe(true);
  });
});
