import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

// Razorpay's HTTP API is faked; no live keys are ever used.
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  createMarketplaceOrder: vi.fn(async (_orderId: string, _receipt: string, amount: number) => ({
    id: `order_${crypto.randomUUID().slice(0, 12)}`,
    amount,
    currency: "INR",
  })),
}));

import { cancelCheckout, placeCheckout } from "@/features/orders/actions/checkout";

afterAll(purgeTestData);
beforeAll(async () => {
  if ((await q(`select 1 from commission_policy_versions where effective_to is null`)).length === 0) {
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 500, 8100, 1000, 0, 400)`,
      [tid("cpv")]
    );
  }
});

const address = { name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", city: "Jaipur", state: "Rajasthan", pincode: "302001" };
const ASKING = 500_000;
const AGREED = 350_000;

async function setup(opts: { respondedAgo?: string; status?: string } = {}) {
  const seller = await makeUser();
  await makeProfile(seller.id, { published: true });
  await verifyIdentity(seller.id);
  const art = await makeArtwork(seller.id, { pricePaise: ASKING });
  const buyer = await makeUser();
  const offerId = tid("off");
  await q(
    `insert into artwork_offers (id, thread_id, artwork_id, buyer_id, seller_id, kind, round, author_side, offer_amount_paise,
                                 asking_price_paise, status, expires_at, responded_at)
     values ($1, $1, $2, $3, $4, 'offer', 0, 'buyer', $5, $6, $7, now() + interval '7 days', now() - $8::interval)`,
    [offerId, art, buyer.id, seller.id, AGREED, ASKING, opts.status ?? "accepted", opts.respondedAgo ?? "1 hour"]
  );
  return { seller, art, buyer, offerId };
}

const start = (buyer: TestUser, offerId: string, extra: Record<string, unknown> = {}) => {
  actAs(buyer);
  return placeCheckout({ address, idempotencyKey: tid("key"), offerId, ...extra });
};

describe("paying for an accepted offer through checkout", () => {
  it("charges the accepted price, ignores a price sent by the client, and uses the offer once", async () => {
    const { art, buyer, offerId } = await setup();
    const r = await start(buyer, offerId, { pricePaise: 1, unitPricePaise: 1, amount: 1 });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;

    const [order] = await q<{ subtotal_paise: number; total_paise: number }>(`select subtotal_paise, total_paise from orders where id = $1`, [r.data.orderId]);
    expect(order.subtotal_paise).toBe(AGREED);
    expect(r.data.amountPaise).toBe(order.total_paise);
    const items = await q<{ unit_price_paise: number }>(`select unit_price_paise from order_items where order_id = $1`, [r.data.orderId]);
    expect(items).toEqual([{ unit_price_paise: AGREED }]);
    // The list price is untouched, and the offer now points at this order.
    expect((await q(`select price_paise from artworks where id = $1`, [art]))[0]).toEqual({ price_paise: ASKING });
    expect((await q(`select used_order_id from artwork_offers where id = $1`, [offerId]))[0]).toEqual({ used_order_id: r.data.orderId });

    // A second checkout on the same offer is refused.
    const again = await start(buyer, offerId);
    expect(again.ok).toBe(false);
  });

  it("refuses another buyer's offer", async () => {
    const { offerId } = await setup();
    const stranger = await makeUser();
    const r = await start(stranger, offerId);
    expect(r.ok).toBe(false);
    expect(await q(`select 1 from orders where buyer_id = $1`, [stranger.id])).toHaveLength(0);
  });

  it("refuses an expired or not-accepted offer", async () => {
    const old = await setup({ respondedAgo: "3 days" });
    expect((await start(old.buyer, old.offerId)).ok).toBe(false);
    const pending = await setup({ status: "pending" });
    expect((await start(pending.buyer, pending.offerId)).ok).toBe(false);
    const declined = await setup({ status: "declined" });
    expect((await start(declined.buyer, declined.offerId)).ok).toBe(false);
  });

  it("still applies the work's own checks (blocked) and gives the offer back when the checkout is cancelled", async () => {
    const blocked = await setup();
    const admin = await makeUser("admin");
    await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [tid("abk"), blocked.art, admin.id]);
    expect((await start(blocked.buyer, blocked.offerId)).ok).toBe(false);
    expect((await q(`select used_order_id from artwork_offers where id = $1`, [blocked.offerId]))[0]).toEqual({ used_order_id: null });

    const ok = await setup();
    const first = await start(ok.buyer, ok.offerId);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    actAs(ok.buyer);
    expect((await cancelCheckout({ orderId: first.data.orderId })).ok).toBe(true);
    expect((await q(`select used_order_id from artwork_offers where id = $1`, [ok.offerId]))[0]).toEqual({ used_order_id: null });
    expect((await start(ok.buyer, ok.offerId)).ok).toBe(true);
  });
});
