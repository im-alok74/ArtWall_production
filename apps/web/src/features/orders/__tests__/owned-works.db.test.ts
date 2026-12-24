import { afterAll, beforeAll, expect, test, vi } from "vitest";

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

import { addToCart } from "@/features/orders/actions/cart";
import { cancelCheckout, placeCheckout } from "@/features/orders/actions/checkout";
import { getOwnedWorks } from "@/features/orders/data";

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

test("owned works are only the viewer's paid ones", async () => {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true });
  await verifyIdentity(artist.id);

  const order = async (buyer: TestUser) => {
    const art = await makeArtwork(artist.id, { pricePaise: 500_000 });
    actAs(buyer);
    expect((await addToCart({ artworkId: art })).ok).toBe(true);
    const r = await placeCheckout({ address, idempotencyKey: tid("key"), onlyArtworkId: art });
    if (!r.ok) throw new Error(r.error);
    return { art, orderId: r.data.orderId };
  };
  const markPaid = (orderId: string) => q(`update seller_orders set status = 'paid' where order_id = $1`, [orderId]);

  const buyer = await makeUser();
  const stranger = await makeUser();
  const paid = await order(buyer);
  await markPaid(paid.orderId);
  await order(buyer); // never paid
  const cancelled = await order(buyer);
  actAs(buyer);
  expect((await cancelCheckout({ orderId: cancelled.orderId })).ok).toBe(true);
  const theirs = await order(stranger);
  await markPaid(theirs.orderId);

  const owned = await getOwnedWorks(buyer.id);
  expect(owned.map((w) => w.artworkId)).toEqual([paid.art]);
  expect(owned[0]).toMatchObject({ pricePaidPaise: 500_000, certificateHash: null });
});
