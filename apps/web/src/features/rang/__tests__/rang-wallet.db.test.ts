import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";
import { createPendingOrder } from "@/features/orders/checkout";
import { captureSellerOrderEscrow, releaseSellerOrderEscrow } from "@/features/orders/escrow";
import { inTransaction } from "@/features/physical-wall/actions/shared";
import { payRangWithdrawal, rejectRangWithdrawal, requestRangWithdrawal } from "@/features/rang/actions";
import { addToCart } from "@/features/orders/actions/cart";
import { placeCheckout } from "@/features/orders/actions/checkout";
import { declineOrder } from "@/features/orders/actions/orders";
import { processOpenOrderRefunds, processOrderRefund } from "@/features/orders/refunds";
import { markPayoutPaid } from "@/features/orders/actions/orders";
import { getAdminOverview } from "@/features/orders/data";
import { walletFor } from "@/features/rang/data";

/** 0115 against a real database: earnings arrive as Rang (1 Rang = ₹1) and can be withdrawn to a bank. */
afterAll(purgeTestData);
beforeAll(async () => {
  await q(`update marketplace_settings set rang_payouts = true where id = 1`);
  if ((await q(`select 1 from commission_policy_versions where effective_to is null`)).length === 0) {
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 500, 8100, 1000, 0, 400)`,
      [tid("cpv")]
    );
  }
});

const address = { name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", line2: "", city: "Jaipur", state: "Rajasthan", pincode: "302001" };

/** An artist sells one work and the escrow is released: returns the artist and what they are owed. */
async function soldAndReleased(pricePaise = 100_000): Promise<{ artist: TestUser; owedPaise: number; payoutId: string }> {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true });
  await verifyIdentity(artist.id);
  const art = await makeArtwork(artist.id, { pricePaise });
  const buyer = await makeUser();
  await q(`insert into cart_items (user_id, artwork_id) values ($1, $2)`, [buyer.id, art]);
  const o = await inTransaction((c) => createPendingOrder(c, { id: buyer.id, email: buyer.email }, address, tid("key"), art));
  const [so] = await q<{ id: string; total_paise: number; commission_policy_version_id: string; platform_fee_paise: number }>(
    `select id, total_paise, commission_policy_version_id, platform_fee_paise from seller_orders where order_id = $1`,
    [o.orderId]
  );
  await inTransaction((c) => captureSellerOrderEscrow(c, so, 3));
  await q(`update seller_orders set status = 'delivered', delivered_at = now(), buyer_confirmed_at = now() where id = $1`, [so.id]);
  expect(await inTransaction((c) => releaseSellerOrderEscrow(c, so.id, { kind: "system", id: null }))).toBe("released");
  const [p] = await q<{ id: string; amount_paise: number }>(`select id, amount_paise from payouts where seller_order_id = $1 and payee_kind = 'artist'`, [so.id]);
  return { artist, owedPaise: p.amount_paise, payoutId: p.id };
}

const ledgerNet = async (like: string) =>
  Number(
    (await q<{ s: string }>(`select coalesce(sum(case when type = 'revenue' then amount_paise else -amount_paise end), 0)::text as s from pw_ledger where source_ref like $1`, [like]))[0].s
  );

describe("Rang wallet (0115)", () => {
  it("an artist's share arrives as Rang the moment escrow is released", async () => {
    const { artist, owedPaise, payoutId } = await soldAndReleased();
    expect(owedPaise).toBe(100_000 - 5_000 + 25_000); // price less 5% commission, plus the pass-through shipping
    expect(await q(`select status, settled_via from payouts where id = $1`, [payoutId])).toEqual([{ status: "paid", settled_via: "rang" }]);
    const w = await walletFor(artist.id);
    expect(w.balancePaise).toBe(owedPaise);
    expect(w.entries).toEqual([expect.objectContaining({ kind: "earning", amountPaise: owedPaise })]);
    expect(await ledgerNet(`rang:payout:${payoutId}:%`)).toBe(0);
  });

  it("with Rang payouts switched off, the payout waits for Finance as before", async () => {
    await q(`update marketplace_settings set rang_payouts = false where id = 1`);
    try {
      const { artist, payoutId } = await soldAndReleased();
      expect(await q(`select status, settled_via from payouts where id = $1`, [payoutId])).toEqual([{ status: "owed", settled_via: null }]);
      expect((await walletFor(artist.id)).balancePaise).toBe(0);

      // Finance pays it by bank; the list tells it apart from one credited as Rang.
      await q(`update marketplace_settings set rang_payouts = true where id = 1`);
      const rang = await soldAndReleased();
      await q(`update "user" set identity_verified = true where id = $1`, [artist.id]);
      const finance = await makeUser("admin");
      await grantTestAdminRole(finance.id, "finance_admin");
      actAs(finance);
      expect((await markPayoutPaid({ payoutId, utr: "UTR445566" })).ok).toBe(true);
      expect(await q(`select settled_via from payouts where id = $1`, [payoutId])).toEqual([{ settled_via: "bank" }]);
      const { payouts } = await getAdminOverview();
      expect(payouts.find((p) => p.id === payoutId)?.statusLabel).toBe("Paid by bank · UTR445566");
      expect(payouts.find((p) => p.id === rang.payoutId)?.statusLabel).toBe("Credited as Rang");
    } finally {
      await q(`update marketplace_settings set rang_payouts = true where id = 1`);
    }
  });

  it("withdrawals: verified earners only, never more than the balance, Finance pays or returns", async () => {
    const { artist, owedPaise } = await soldAndReleased();
    // Verified to sell (Bible §2); withdrawals check again, as a verification
    // can be withdrawn on re-review after the sale.
    await q(`update "user" set identity_verified = false where id = $1`, [artist.id]);
    actAs(artist);
    expect(await requestRangWithdrawal({ amountPaise: 10_000 })).toMatchObject({ ok: false, error: expect.stringContaining("Verify your identity") });
    await q(`update "user" set identity_verified = true where id = $1`, [artist.id]);
    expect(await requestRangWithdrawal({ amountPaise: owedPaise + 1 })).toMatchObject({ ok: false, error: expect.stringContaining("more Rang") });
    expect((await walletFor(artist.id)).balancePaise).toBe(owedPaise); // nothing taken by the refused request

    const first = await requestRangWithdrawal({ amountPaise: 50_000 });
    if (!first.ok) throw new Error(first.error);
    expect((await walletFor(artist.id)).balancePaise).toBe(owedPaise - 50_000); // reserved at once
    expect(await requestRangWithdrawal({ amountPaise: 100 })).toMatchObject({ ok: false, error: expect.stringContaining("already have a withdrawal") });
    // Two requests at the same moment make exactly one withdrawal (database lock, not just a read).
    const raced = await Promise.all([requestRangWithdrawal({ amountPaise: 100 }), requestRangWithdrawal({ amountPaise: 100 })]);
    expect(raced.every((r) => !r.ok && r.error.includes("already have a withdrawal"))).toBe(true);
    expect(await q(`select 1 from rang_withdrawals where user_id = $1 and status = 'requested'`, [artist.id])).toHaveLength(1);

    // Only a Finance Admin decides it.
    expect((await payRangWithdrawal({ withdrawalId: first.data.id, utr: "UTR998877" })).ok).toBe(false);
    const finance = await makeUser("admin");
    await grantTestAdminRole(finance.id, "finance_admin");
    actAs(finance);
    expect((await rejectRangWithdrawal({ withdrawalId: first.data.id, note: "Bank details do not match" })).ok).toBe(true);
    expect((await walletFor(artist.id)).balancePaise).toBe(owedPaise); // back in the wallet
    expect((await payRangWithdrawal({ withdrawalId: first.data.id, utr: "UTR998877" })).ok).toBe(false); // already decided

    actAs(artist);
    const second = await requestRangWithdrawal({ amountPaise: 20_000 });
    if (!second.ok) throw new Error(second.error);
    actAs(finance);
    expect((await payRangWithdrawal({ withdrawalId: second.data.id, utr: "x" })).ok).toBe(false); // UTR too short
    expect((await payRangWithdrawal({ withdrawalId: second.data.id, utr: "UTR112233" })).ok).toBe(true);
    const w = await walletFor(artist.id);
    expect(w.balancePaise).toBe(owedPaise - 20_000);
    expect(w.withdrawals.map((x) => x.status)).toEqual(["paid", "rejected"]);
    expect(w.entries.map((e) => e.kind).sort()).toEqual(["earning", "withdrawal", "withdrawal", "withdrawal_reversed"]);
    expect(await ledgerNet(`rang:withdrawal:${second.data.id}:%`)).toBe(0);
    expect(await q(`select 1 from pw_audit_log where action = 'rang.withdrawal_paid' and subject_id = $1`, [second.data.id])).toHaveLength(1);
  });

  it("two withdrawal requests at once, with none open, make exactly one", async () => {
    const { artist } = await soldAndReleased();
    await q(`update "user" set identity_verified = true where id = $1`, [artist.id]);
    actAs(artist);
    const both = await Promise.all([requestRangWithdrawal({ amountPaise: 1_000 }), requestRangWithdrawal({ amountPaise: 2_000 })]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.filter((r) => !r.ok && r.error.includes("already have a withdrawal"))).toHaveLength(1);
    expect(await q(`select 1 from rang_withdrawals where user_id = $1`, [artist.id])).toHaveLength(1);
  });

  it("an earner pays a whole order with Rang; a short wallet is refused before any order; a refund goes back to the wallet", async () => {
    const { artist: earner, owedPaise } = await soldAndReleased(); // 1,200 Rang
    const seller = await makeUser();
    await makeProfile(seller.id, { published: true });
    await verifyIdentity(seller.id);
    const small = await makeArtwork(seller.id, { pricePaise: 50_000 });
    const big = await makeArtwork(seller.id, { pricePaise: 500_000 });
    actAs(earner);
    expect((await addToCart({ artworkId: small })).ok).toBe(true);
    expect((await addToCart({ artworkId: big })).ok).toBe(true);

    expect(await placeCheckout({ address, idempotencyKey: tid("key"), onlyArtworkId: big, payWith: "rang" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Pay by card instead"),
    });
    expect(await q(`select 1 from orders where buyer_id = $1`, [earner.id])).toHaveLength(0); // nothing held

    const paid = await placeCheckout({ address, idempotencyKey: tid("key"), onlyArtworkId: small, payWith: "rang" });
    if (!paid.ok) throw new Error(paid.error);
    expect(paid.data.status).toBe("paid");
    const total = 50_000 + 25_000;
    expect((await walletFor(earner.id)).balancePaise).toBe(owedPaise - total);
    expect(await q(`select status from orders where id = $1`, [paid.data.orderId])).toEqual([{ status: "paid" }]);
    expect(await q(`select provider, amount_paise, status from order_payments where order_id = $1`, [paid.data.orderId])).toEqual([
      { provider: "rang", amount_paise: total, status: "captured" },
    ]);
    expect(await q(`select status from artworks where id = $1`, [small])).toEqual([{ status: "sold" }]);
    expect(await ledgerNet(`rang:order:${paid.data.orderId}:%`)).toBe(0);
    // What was paid (the Rang payment) equals the order total, and the Rang spent is exactly that.
    expect(await q(`select direction, amount_paise::int as amount_paise from rang_entries where source_ref = $1`, [`spend:${paid.data.orderId}`])).toEqual([
      { direction: "debit", amount_paise: total },
    ]);

    // The artist declines: the refund goes back to the buyer's Rang wallet, not to Razorpay.
    const [so] = await q<{ id: string }>(`select id from seller_orders where order_id = $1`, [paid.data.orderId]);
    actAs(seller);
    expect((await declineOrder({ sellerOrderId: so.id, reason: "frame cracked" })).ok).toBe(true);
    await processOpenOrderRefunds();
    expect((await walletFor(earner.id)).balancePaise).toBe(owedPaise);
    // Exactly once: running the refund again changes nothing.
    const [refund] = await q<{ id: string }>(`select id from order_refunds where seller_order_id = $1`, [so.id]);
    await q(`update order_refunds set status = 'failed' where id = $1`, [refund.id]); // as if the first run's mark had been lost
    await processOrderRefund(refund.id);
    await processOpenOrderRefunds();
    expect((await walletFor(earner.id)).balancePaise).toBe(owedPaise);
    expect(await q(`select 1 from rang_entries where source_ref = $1`, [`spend_refunded:${refund.id}`])).toHaveLength(1);
    expect(await q(`select status from order_refunds where seller_order_id = $1`, [so.id])).toEqual([{ status: "processed" }]);
    expect(await q(`select status from seller_orders where id = $1`, [so.id])).toEqual([{ status: "refunded" }]);
  });

  it("the balance can never go below zero, even written straight to the table", async () => {
    const u = await makeUser();
    await q(`insert into rang_accounts (user_id) values ($1)`, [u.id]);
    await expect(q(`update rang_accounts set balance_paise = -1 where user_id = $1`, [u.id])).rejects.toThrow();
  });
});
