import { afterAll, describe, expect, it } from "vitest";

import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { loadDemandStatus, runDemandAggregation } from "@/features/demand/aggregate";
import { purchasability } from "@/features/marketplace/purchasable";

const thresholdRows: string[] = [];

afterAll(async () => {
  if (thresholdRows.length) await q(`delete from demand_thresholds where id = any($1)`, [thresholdRows]);
  await purgeTestData();
});

/** `n` fresh NFC taps: 5 x 1.0 each under the 0125/0129 defaults. */
async function taps(artworkId: string, n: number) {
  for (let i = 0; i < n; i++) {
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'nfc_tap', 5, 1)`, [artworkId]);
  }
}

async function crossedAt(artworkId: string) {
  const [row] = await q<{ threshold_crossed_at: Date | null }>(
    `select threshold_crossed_at from demand_aggregates where artwork_id = $1`,
    [artworkId]
  );
  return row?.threshold_crossed_at ?? null;
}

async function exhibitedWork(category: string | null = null) {
  const owner = await makeUser();
  const art = await makeArtwork(owner.id, { category, pricePaise: 500_000 });
  await q(`update artworks set exhibition_status = 'on_display', status = 'available' where id = $1`, [art]);
  return { owner, art };
}

describe("demand-triggered sale (Patent Cluster 2)", () => {
  it("0127 seeds a platform default that applies to any work", async () => {
    const [row] = await q<{ t: number }>(`select demand_threshold_for($1) as t`, [tid("art")]);
    expect(row.t).toBe(40);
  });

  it("opens an exhibited work for sale once its score crosses the threshold, and keeps it open", async () => {
    const { owner, art } = await exhibitedWork();
    await taps(art, 7); // 35 < 40
    await runDemandAggregation({ triggeredSale: true });
    expect(await crossedAt(art)).toBeNull();
    expect((await loadDemandStatus(art)).thresholdCrossed).toBe(false);

    await taps(art, 2); // 45 >= 40
    const run = await runDemandAggregation({ triggeredSale: true });
    expect(run.triggered).toBeGreaterThanOrEqual(1);
    const first = await crossedAt(art);
    expect(first).not.toBeNull();

    // A later run does not move or clear it.
    await runDemandAggregation({ triggeredSale: true });
    expect((await crossedAt(art))?.getTime()).toBe(first!.getTime());

    // The page's rule now offers Buy Now to a visitor.
    const status = await loadDemandStatus(art);
    expect(status).toEqual({ label: "Strong Demand", thresholdCrossed: true });
    const work = { ownerId: owner.id, status: "available", pricePaise: 500_000, exhibitionStatus: "on_display", sellerIdentityVerified: true, sellerIsSample: false };
    expect(purchasability(work, null, true, status.thresholdCrossed).buyable).toBe(true);
  });

  it("never triggers for a work that is not exhibited, or with the sale switched off", async () => {
    const owner = await makeUser();
    const listed = await makeArtwork(owner.id);
    await taps(listed, 20);
    const { art: exhibited } = await exhibitedWork();
    await taps(exhibited, 20);

    await runDemandAggregation({ triggeredSale: false });
    expect(await crossedAt(exhibited)).toBeNull();
    await runDemandAggregation({ triggeredSale: true });
    expect(await crossedAt(listed)).toBeNull();
    expect(await crossedAt(exhibited)).not.toBeNull();
  });

  it("an art-form threshold outranks the default", async () => {
    const id = tid("dth");
    thresholdRows.push(id);
    await q(`insert into demand_thresholds (id, art_form, threshold) values ($1, 'SCULPTURE', 1000)`, [id]);
    const { art: sculpture } = await exhibitedWork("sculpture");
    const { art: painting } = await exhibitedWork("painting");
    await taps(sculpture, 10);
    await taps(painting, 10);
    await runDemandAggregation({ triggeredSale: true });
    expect(await crossedAt(sculpture)).toBeNull();
    expect(await crossedAt(painting)).not.toBeNull();
  });

  it("the public status carries a label and a boolean, never a number (§44)", async () => {
    const { art } = await exhibitedWork();
    await taps(art, 7); // 35 / 40 = 0.875
    await runDemandAggregation({ triggeredSale: true });
    const status = await loadDemandStatus(art);
    expect(status).toEqual({ label: "Almost Available", thresholdCrossed: false });
    expect(JSON.stringify(status)).not.toMatch(/\d/);

    expect(await loadDemandStatus(tid("art"))).toEqual({ label: null, thresholdCrossed: false });
  });
});
