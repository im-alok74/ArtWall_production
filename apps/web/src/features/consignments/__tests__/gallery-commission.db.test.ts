import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";
import { endConsignment, proposeConsignment, resolveGalleryCommission, respondToConsignment } from "@/features/consignments/actions";
import { settleFacilitatorCommissions } from "@/features/consignments/settle";
import { saleIdFor, tokenIdFor } from "@/features/blockchain/sale-chain";
import { loadCart } from "@/features/orders/cart";
import { createPendingOrder } from "@/features/orders/checkout";
import { captureSellerOrderEscrow, releaseSellerOrderEscrow } from "@/features/orders/escrow";
import { inTransaction } from "@/features/physical-wall/actions/shared";

/**
 * Bible §A15 against a real database: a gallery's commission is recorded on the
 * order from a consignment the artist confirmed, held at escrow release, and
 * paid only once the certificate transfer confirms (or a Finance Admin decides).
 */
afterAll(purgeTestData);
// Other suites close the seeded commission version and purge their own; make sure one is open.
beforeAll(async () => {
  if ((await q(`select 1 from commission_policy_versions where effective_to is null`)).length === 0) {
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 500, 8100, 1000, 0, 400)`,
      [tid("cpv")]
    );
  }
});

const address = { name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", line2: "", city: "Jaipur", state: "Rajasthan", pincode: "302001" };

async function gallery(): Promise<TestUser> {
  const u = await makeUser();
  await q(`insert into curators (id, user_id, display_name, status) values ($1, $2, 'Gallery', 'active')`, [tid("cur"), u.id]);
  return u;
}

async function artist(pricePaise = 100_000) {
  const user = await makeUser();
  await makeProfile(user.id, { published: true });
  await verifyIdentity(user.id);
  const art = await makeArtwork(user.id, { pricePaise });
  return { user, art };
}

/** Consigned and confirmed: returns the consignment id. */
async function consign(g: TestUser, a: { user: TestUser; art: string }, kind: "consignment" | "gallery" = "consignment") {
  actAs(g);
  const p = await proposeConsignment({ artworkId: a.art, kind });
  if (!p.ok) throw new Error(p.error);
  actAs(a.user);
  const r = await respondToConsignment({ consignmentId: p.data.id, accept: true });
  if (!r.ok) throw new Error(r.error);
  return p.data.id;
}

/** Check out, capture, deliver and release: returns the seller order and its one item. */
async function buyAndRelease(buyer: TestUser, artId: string, curatorUserId: string | null = null) {
  await q(`insert into cart_items (user_id, artwork_id, curator_user_id) values ($1, $2, $3)`, [buyer.id, artId, curatorUserId]);
  const o = await inTransaction((c) => createPendingOrder(c, { id: buyer.id, email: buyer.email }, address, tid("key"), artId));
  const [so] = await q<{ id: string; total_paise: number; commission_policy_version_id: string; platform_fee_paise: number }>(
    `select id, total_paise, commission_policy_version_id, platform_fee_paise from seller_orders where order_id = $1`,
    [o.orderId]
  );
  await inTransaction((c) => captureSellerOrderEscrow(c, so, 3));
  await q(`update seller_orders set status = 'delivered', delivered_at = now(), buyer_confirmed_at = now() where id = $1`, [so.id]);
  expect(await inTransaction((c) => releaseSellerOrderEscrow(c, so.id, { kind: "system", id: null }))).toBe("released");
  const [item] = await q<{ id: string; facilitator_user_id: string | null; consignment_id: string | null; facilitator_fee_paise: number; curator_fee_paise: number; seller_net_paise: number }>(
    `select id, facilitator_user_id, consignment_id, facilitator_fee_paise, curator_fee_paise, seller_net_paise from order_items where seller_order_id = $1`,
    [so.id]
  );
  return { so, item };
}

/** Chain writes on, as in production; nothing is sent (no worker runs in the test). */
function chainOn() {
  vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
  vi.stubEnv("CHAIN_NFC_HASH_KEY", "k".repeat(32));
  vi.stubEnv("MERKLE_VERIFIER_ADDRESS", "");
}
const settlementBps = async (orderItemId: string) =>
  (await q<{ payload: { bps: { platformBps: number; curatorBps: number; artistBps: number } } }>(
    `select payload from chain_outbox where idempotency_key = $1`,
    [`sale:${saleIdFor(orderItemId)}`]
  ))[0]?.payload.bps ?? null;
const clearChain = (artId: string, itemId: string) =>
  q(`delete from chain_outbox where idempotency_key = any($1::text[])`, [[`artwork:${tokenIdFor(artId)}`, `sale:${saleIdFor(itemId)}`, `transfer:${itemId}`]]);

const ledgerNet = async (like: string) =>
  Number(
    (
      await q<{ s: string }>(
        `select coalesce(sum(case when type = 'revenue' then amount_paise else -amount_paise end), 0)::text as s from pw_ledger where source_ref like $1`,
        [like]
      )
    )[0].s
  );

describe("consignments (§A15)", () => {
  it("only an active curator records one, never for their own work, never above the policy cap; the artist confirms", async () => {
    const a = await artist();
    const g = await gallery();
    const notCurator = await makeUser();

    actAs(notCurator);
    expect(await proposeConsignment({ artworkId: a.art, kind: "consignment" })).toMatchObject({ ok: false, error: expect.stringContaining("approved curator") });
    actAs(g);
    expect(await proposeConsignment({ artworkId: a.art, kind: "consignment", commissionBps: 1501 })).toMatchObject({ ok: false, error: expect.stringContaining("at most 15%") });
    expect(await proposeConsignment({ artworkId: a.art, kind: "gallery", commissionBps: 501 })).toMatchObject({ ok: false, error: expect.stringContaining("at most 5%") });
    const ownArt = await makeArtwork(g.id, { pricePaise: 10_000 });
    expect(await proposeConsignment({ artworkId: ownArt, kind: "consignment" })).toMatchObject({ ok: false, error: expect.stringContaining("your own work") });

    const p = await proposeConsignment({ artworkId: a.art, kind: "consignment" });
    if (!p.ok) throw new Error(p.error);
    expect(p.data.commissionBps).toBe(1500); // the policy rate by default
    expect(await proposeConsignment({ artworkId: a.art, kind: "gallery" })).toMatchObject({ ok: false, error: expect.stringContaining("already has a consignment") });

    // Not in force until the artist confirms: a buyer's cart shows no gallery share.
    const buyer = await makeUser();
    await q(`insert into cart_items (user_id, artwork_id) values ($1, $2)`, [buyer.id, a.art]);
    expect((await loadCart(buyer.id)).groups[0].facilitatorFeePaise).toBe(0);

    // Only the artist can answer it.
    expect(await respondToConsignment({ consignmentId: p.data.id, accept: true })).toMatchObject({ ok: false });
    actAs(a.user);
    expect(await respondToConsignment({ consignmentId: p.data.id, accept: true })).toEqual({ ok: true, data: { status: "active" } });
    expect(await respondToConsignment({ consignmentId: p.data.id, accept: false })).toMatchObject({ ok: false, error: expect.stringContaining("already active") });
    expect((await loadCart(buyer.id)).groups[0].facilitatorFeePaise).toBe(15_000);
    expect(await q(`select 1 from pw_audit_log where action = 'consignment.confirmed' and subject_id = $1`, [a.art])).toHaveLength(1);

    // Ending it stops it applying to new orders.
    expect((await endConsignment({ consignmentId: p.data.id })).ok).toBe(true);
    expect((await loadCart(buyer.id)).groups[0].facilitatorFeePaise).toBe(0);
  });

  it("checkout records the gallery as facilitator; the curator-collection share does not also apply", async () => {
    const a = await artist(200_000);
    const g = await gallery();
    const consignment = await consign(g, a);
    const curator = await gallery(); // a different curator who put the work in a collection
    const buyer = await makeUser();
    await q(`insert into cart_items (user_id, artwork_id, curator_user_id) values ($1, $2, $3)`, [buyer.id, a.art, curator.id]);
    const o = await inTransaction((c) => createPendingOrder(c, { id: buyer.id, email: buyer.email }, address, tid("key")));
    const [item] = await q<{ facilitator_user_id: string; consignment_id: string; facilitator_fee_paise: number; curator_fee_paise: number; curator_user_id: string | null; platform_fee_paise: number; seller_net_paise: number }>(
      `select facilitator_user_id, consignment_id, facilitator_fee_paise, curator_fee_paise, curator_user_id, platform_fee_paise, seller_net_paise
       from order_items where order_id = $1`,
      [o.orderId]
    );
    expect(item).toMatchObject({ facilitator_user_id: g.id, consignment_id: consignment, facilitator_fee_paise: 30_000, curator_fee_paise: 0, curator_user_id: null });
    expect(item.platform_fee_paise + item.facilitator_fee_paise + item.seller_net_paise).toBe(200_000);
    const [so] = await q<{ facilitator_fee_paise: number }>(`select facilitator_fee_paise from seller_orders where order_id = $1`, [o.orderId]);
    expect(so.facilitator_fee_paise).toBe(30_000);
    // 0097's freeze covers the facilitator's part too: nobody rewrites who earns it or how much.
    await expect(q(`update order_items set facilitator_fee_paise = 0, seller_net_paise = seller_net_paise + 30000 where order_id = $1`, [o.orderId])).rejects.toThrow(/immutable/);
    await expect(q(`update order_items set facilitator_user_id = $2 where order_id = $1`, [o.orderId, curator.id])).rejects.toThrow(/immutable/);
    await q(`update order_items set active = false where order_id = $1`, [o.orderId]); // releasing the line still works
  });

  it("the gallery buying a work it consigns is not its own facilitator", async () => {
    const a = await artist();
    const g = await gallery();
    await consign(g, a);
    await q(`insert into cart_items (user_id, artwork_id) values ($1, $2)`, [g.id, a.art]);
    expect((await loadCart(g.id)).groups[0].facilitatorFeePaise).toBe(0);
  });
});

describe("gallery commission is paid only on certificate transfer (§A15)", () => {
  it("release holds it; no transfer means it stays held; a confirmed transfer pays the gallery", async () => {
    const a = await artist(100_000);
    const g = await gallery();
    await consign(g, a);
    const buyer = await makeUser();
    chainOn();
    const { so, item } = await buyAndRelease(buyer, a.art);
    try {
      expect(item.facilitator_fee_paise).toBe(15_000);
      // Rule 29: the work is registered, but its settlement waits until the commission is decided.
      expect(await q(`select 1 from chain_outbox where idempotency_key = $1`, [`artwork:${tokenIdFor(a.art)}`])).toHaveLength(1);
      expect(await settlementBps(item.id)).toBeNull();

      const [held] = await q<{ id: string; status: string; amount_paise: number }>(`select id, status, amount_paise from facilitator_commissions where order_item_id = $1`, [item.id]);
      expect(held).toMatchObject({ status: "held", amount_paise: 15_000 });
      // The artist is paid their share now; the gallery is not paid yet.
      const payouts = await q<{ payee_kind: string; payee_user_id: string; amount_paise: number }>(
        `select payee_kind, payee_user_id, amount_paise from payouts where seller_order_id = $1 order by payee_kind`,
        [so.id]
      );
      expect(payouts).toEqual([{ payee_kind: "artist", payee_user_id: a.user.id, amount_paise: so.total_paise - so.platform_fee_paise - 15_000 }]);
      const [hold] = await q<{ id: string }>(`select id from escrow_holds where seller_order_id = $1`, [so.id]);
      expect(await ledgerNet(`escrow:${hold.id}:%`)).toBe(0); // capture and release each balance, the gallery's hold included
      expect(Number((await q<{ s: string }>(`select coalesce(sum(amount_paise), 0)::text as s from escrow_releases where escrow_hold_id = $1`, [hold.id]))[0].s)).toBe(so.total_paise);

      // No transfer queued (the buyer has no wallet): the daily run leaves it held.
      await settleFacilitatorCommissions();
      expect((await q<{ status: string }>(`select status from facilitator_commissions where id = $1`, [held.id]))[0].status).toBe("held");

      // Queued but not confirmed: still held.
      const key = `transfer:${item.id}`;
      await q(`insert into chain_outbox (id, idempotency_key, kind, payload, status) values ($1, $2, 'ownership_transfer', '{}'::jsonb, 'submitted')`, [tid("cob"), key]);
      await settleFacilitatorCommissions();
      expect((await q<{ status: string }>(`select status from facilitator_commissions where id = $1`, [held.id]))[0].status).toBe("held");

      // Confirmed on chain: paid, once.
      await q(`update chain_outbox set status = 'confirmed', confirmed_at = now() where idempotency_key = $1`, [key]);
      const r = await settleFacilitatorCommissions();
      expect(r.paid).toBeGreaterThanOrEqual(1);
      await settleFacilitatorCommissions();
      expect((await q(`select 1 from facilitator_commissions where id = $1 and status = 'paid' and resolved_via = 'transfer'`, [held.id]))).toHaveLength(1);
      expect(await q<{ amount_paise: number }>(`select amount_paise from payouts where seller_order_id = $1 and payee_kind = 'gallery' and payee_user_id = $2`, [so.id, g.id])).toEqual([
        { amount_paise: 15_000 },
      ]);
      expect(await ledgerNet(`facilitator:${held.id}:%`)).toBe(0);
      // Paid: the settlement now goes on chain with the gallery's 15% in the curator slot.
      expect(await settlementBps(item.id)).toMatchObject({ platformBps: 500, curatorBps: 1500, artistBps: 8000 });
    } finally {
      vi.unstubAllEnvs();
      await clearChain(a.art, item.id);
    }
  });

  it("a work with no gallery is still settled on chain at release", async () => {
    const a = await artist(100_000);
    const buyer = await makeUser();
    chainOn();
    const { item } = await buyAndRelease(buyer, a.art);
    try {
      expect(await settlementBps(item.id)).toMatchObject({ platformBps: 500, curatorBps: 0, artistBps: 9500 });
    } finally {
      vi.unstubAllEnvs();
      await clearChain(a.art, item.id);
    }
  });

  it("a Finance Admin returns a held commission to the artist, with a reason; nobody else can", async () => {
    const a = await artist(100_000);
    const g = await gallery();
    await consign(g, a, "gallery");
    const buyer = await makeUser();
    chainOn();
    const { so, item } = await buyAndRelease(buyer, a.art);
    try {
      expect(item.facilitator_fee_paise).toBe(5_000);
      expect(await settlementBps(item.id)).toBeNull();
      const [held] = await q<{ id: string }>(`select id from facilitator_commissions where order_item_id = $1`, [item.id]);

      actAs(a.user);
      expect((await resolveGalleryCommission({ commissionId: held.id, outcome: "return_to_artist", note: "no transfer happened" })).ok).toBe(false);
      const finance = await makeUser("admin");
      await grantTestAdminRole(finance.id, "finance_admin");
      actAs(finance);
      expect((await resolveGalleryCommission({ commissionId: held.id, outcome: "return_to_artist", note: "" })).ok).toBe(false);
      expect(await resolveGalleryCommission({ commissionId: held.id, outcome: "return_to_artist", note: "Buyer has no wallet; sale cancelled with the gallery" })).toEqual({
        ok: true,
        data: { outcome: "return_to_artist" },
      });
      expect(await q<{ status: string; resolved_via: string; resolved_by: string }>(`select status, resolved_via, resolved_by from facilitator_commissions where id = $1`, [held.id])).toEqual([
        { status: "returned", resolved_via: "admin", resolved_by: finance.id },
      ]);
      expect(await q<{ amount_paise: number }>(`select amount_paise from payouts where seller_order_id = $1 and payee_kind = 'artist_return'`, [so.id])).toEqual([{ amount_paise: 5_000 }]);
      expect(await ledgerNet(`facilitator:${held.id}:%`)).toBe(0);
      expect(await resolveGalleryCommission({ commissionId: held.id, outcome: "pay_gallery", note: "changed my mind" })).toMatchObject({ ok: false, error: expect.stringContaining("already been settled") });
      expect(await q(`select 1 from pw_audit_log where action = 'gallery_commission.returned_by_admin' and subject_id = $1`, [held.id])).toHaveLength(1);
      // Returned: the chain records the gallery's 5% as the artist's.
      expect(await settlementBps(item.id)).toMatchObject({ platformBps: 500, curatorBps: 0, artistBps: 9500 });
    } finally {
      vi.unstubAllEnvs();
      await clearChain(a.art, item.id);
    }
  });
});
