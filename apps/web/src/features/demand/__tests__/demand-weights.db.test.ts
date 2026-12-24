import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { listDemandWeightVersions, publishDemandWeights } from "@/features/demand/actions";
import { runDemandAggregation } from "@/features/demand/aggregate";
import { DEFAULT_SIGNAL_CONFIDENCE, DEFAULT_SIGNAL_WEIGHTS } from "@/features/demand/weights";

const policy = { confidences: { ...DEFAULT_SIGNAL_CONFIDENCE }, halfLifeDays: 14 };

/**
 * Bible §43: weights are configurable. These tests publish real versions, so
 * they put the open version back exactly as they found it afterwards: other
 * suites (and the aggregation) read whichever row is open.
 */
let originalOpenId: string | null = null;
const published: string[] = [];

beforeAll(async () => {
  const [row] = await q<{ id: string }>(`select id from demand_weight_versions where effective_to is null`);
  originalOpenId = row?.id ?? null;
});

afterAll(async () => {
  await q(`alter table demand_weight_versions disable trigger user`);
  if (published.length) await q(`delete from demand_weight_versions where id = any($1)`, [published]);
  if (originalOpenId) await q(`update demand_weight_versions set effective_to = null where id = $1`, [originalOpenId]);
  await q(`alter table demand_weight_versions enable trigger user`);
  await purgeTestData();
});

const justification = "tuning after the pilot venue";

describe("demand weight versions (Bible §43)", () => {
  it("migration 0125 seeds version 1 with the default table", async () => {
    const [v1] = await q<{ weights: Record<string, number> }>(`select weights from demand_weight_versions where id = 'dwv_v1'`);
    expect(v1.weights).toEqual(DEFAULT_SIGNAL_WEIGHTS);
  });

  it("only an analytics admin (or super admin) can read or publish", async () => {
    const artist = await makeUser();
    const plainAdmin = await makeUser("admin");
    for (const who of [artist, plainAdmin]) {
      actAs(who);
      expect(await listDemandWeightVersions()).toEqual([]);
      expect((await publishDemandWeights({ weights: { ...DEFAULT_SIGNAL_WEIGHTS, view: 2 }, ...policy, justification })).ok).toBe(false);
    }
  });

  it("publishes a new version, closes the old one, audits it, and the aggregate uses it", async () => {
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "analytics_admin");
    actAs(admin);

    // Same weights as the live version: nothing to publish.
    const live = (await listDemandWeightVersions()).find((v) => v.effectiveTo === null)!;
    expect(live).toBeTruthy();
    const same = await publishDemandWeights({
      weights: live.weights,
      confidences: live.confidences,
      halfLifeDays: live.halfLifeDays,
      justification,
    });
    expect(same.ok).toBe(false);

    // Bad input never reaches the table.
    const keep = { confidences: live.confidences, halfLifeDays: live.halfLifeDays };
    expect((await publishDemandWeights({ weights: { ...live.weights, view: -1 }, ...keep, justification })).ok).toBe(false);
    expect((await publishDemandWeights({ weights: live.weights, ...keep, halfLifeDays: 0, justification })).ok).toBe(false);
    expect(
      (await publishDemandWeights({ weights: live.weights, confidences: { ...live.confidences, view: 1.5 }, halfLifeDays: 14, justification })).ok
    ).toBe(false);
    expect((await publishDemandWeights({ weights: { ...live.weights, view: 7 }, ...keep, justification: "x" })).ok).toBe(false);

    const result = await publishDemandWeights({
      weights: { ...live.weights, view: 7, scan: 4 },
      confidences: { ...live.confidences, view: 0.5 },
      halfLifeDays: 30,
      note: "pilot",
      justification,
    });
    if (!result.ok) throw new Error(result.error);
    published.push(result.data.id);
    expect(result.data.version).toBe(live.version + 1);

    const open = await q<{ id: string }>(`select id from demand_weight_versions where effective_to is null`);
    expect(open).toEqual([{ id: result.data.id }]);
    const [old] = await q<{ effective_to: Date | null }>(`select effective_to from demand_weight_versions where id = $1`, [live.id]);
    expect(old.effective_to).not.toBeNull();

    const [audit] = await q<{ justification: string; before: { version: number }; after: { weights: Record<string, number> } }>(
      `select justification, before, after from pw_audit_log where action = 'demand.weights.publish' and subject_id = $1`,
      [result.data.id]
    );
    expect(audit.justification).toBe(justification);
    expect(audit.before.version).toBe(live.version);
    expect(audit.after.weights.view).toBe(7);

    // The aggregation re-weights from the open version, not the snapshot on the row.
    const artworkId = tid("art");
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'view', 1, 2)`, [artworkId]);
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'mystery', 2, 1)`, [artworkId]);
    await runDemandAggregation();
    const [agg] = await q<{ score: number }>(`select score from demand_aggregates where artwork_id = $1`, [artworkId]);
    // view: weight 7 x 2 x confidence 0.5 from the open version; 'mystery' is
    // not in it, so its row weight 2 counts at full confidence.
    expect(agg.score).toBeCloseTo(7 * 2 * 0.5 + 2, 3);
  });

  it("a published version can never be edited or deleted", async () => {
    await expect(q(`update demand_weight_versions set weights = '{}'::jsonb where id = 'dwv_v1'`)).rejects.toThrow(/immutable/);
    await expect(q(`delete from demand_weight_versions where id = 'dwv_v1'`)).rejects.toThrow(/never deleted/);
  });

  it("allows only one open version", async () => {
    await expect(
      q(`insert into demand_weight_versions (id, version, weights) values ($1, 9999, '{}'::jsonb)`, [tid("dwv")])
    ).rejects.toThrow(/one_open|duplicate/);
  });
});
