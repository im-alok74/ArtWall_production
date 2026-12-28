import "server-only";

import type { PoolClient } from "pg";

import type { Address } from "@/features/orders/address";
import { activeFacilitatorJoin, facilitatorFromRow } from "@/features/consignments/consignment";
import { BLOCKED_SQL, classifyCartRow, EXHIBITION_LOCKED_SQL, ISSUE_MESSAGES, primarySaleDecision, SELLER_VERIFIED_SQL } from "@/features/orders/cart-rules";
import { checkoutTotals, groupBySeller, type CartLine } from "@/features/orders/money";
import { getMarketplaceSettings, getOpenCommissionSplit } from "@/features/orders/settings";
import { recordOrderEvent, releaseArtworks, transitionSellerOrder } from "@/features/orders/transitions";
import { OFFER_PAY_WINDOW_HOURS } from "@/features/offers/rules";
import { newId, PreconditionError } from "@/features/physical-wall/actions/shared";
import { logPolicyDecision } from "@/features/policy/log";

/**
 * Turn a cart into a pending order: one parent `orders` row, one `seller_orders`
 * row per seller, an `order_items` row per work, and every work reserved. All
 * in the caller's transaction.
 *
 * Every price and fee here is read from the database (artworks.price_paise,
 * the open commission policy version, marketplace_settings); the only things
 * that come from the browser are the address and an idempotency key.
 */

export interface PendingOrder {
  orderId: string;
  orderNumber: string;
  totalPaise: number;
  providerOrderId: string | null;
  /** True when this call returned an order created by an earlier identical request. */
  reused: boolean;
  status: string;
}

export async function createPendingOrder(
  client: PoolClient,
  buyer: { id: string; email: string },
  address: Address,
  idempotencyKey: string,
  /** "Buy now": check out this one cart line instead of the whole cart. */
  onlyArtworkId: string | null = null,
  /** Pay for an accepted offer: the thread's head id. The price comes from the offer, never the caller. */
  offerId: string | null = null
): Promise<PendingOrder> {
  // A double-click or a retry after a dropped response returns the same order.
  const existing = await client.query<{ id: string; order_number: string; total_paise: number; provider_order_id: string | null; status: string }>(
    `select id, order_number, total_paise, provider_order_id, status from orders where buyer_id = $1 and idempotency_key = $2`,
    [buyer.id, idempotencyKey]
  );
  if (existing.rows[0]) {
    const o = existing.rows[0];
    // Same order, but the buyer may have corrected the address since: while it
    // is still unpaid the latest one wins (price does not depend on it).
    if (o.status === "pending_payment") {
      await client.query(`update orders set shipping_address = $2, buyer_phone = $3, updated_at = now() where id = $1`, [o.id, JSON.stringify(address), address.phone]);
    }
    return { orderId: o.id, orderNumber: o.order_number, totalPaise: o.total_paise, providerOrderId: o.provider_order_id, reused: true, status: o.status };
  }

  // Free works held by checkouts nobody finished, so they are buyable again.
  await expireOverdueCheckouts(client);

  // An accepted offer: checked and locked here, consumed once the order row exists.
  let offer: { artworkId: string; amountPaise: number } | null = null;
  if (offerId) {
    const o = await client.query<{ artwork_id: string; buyer_id: string; status: string; ok_window: boolean; used_order_id: string | null; amount: number }>(
      `select h.artwork_id, h.buyer_id, h.status, (h.responded_at + make_interval(hours => $2) > now()) as ok_window, h.used_order_id,
              (select m.offer_amount_paise from artwork_offers m where m.thread_id = h.thread_id order by m.round desc limit 1) as amount
       from artwork_offers h where h.id = $1 and h.round = 0 for update`,
      [offerId, OFFER_PAY_WINDOW_HOURS]
    );
    const h = o.rows[0];
    // Same message for missing and not-yours: do not confirm another buyer's offer exists.
    if (!h || h.buyer_id !== buyer.id) throw new PreconditionError("We couldn't find that offer.");
    if (h.status !== "accepted") throw new PreconditionError("That offer has not been accepted.");
    if (!h.ok_window) throw new PreconditionError("The time to pay for this accepted offer has passed.");
    if (h.used_order_id) throw new PreconditionError("This offer already has a checkout. Open it from your orders.");
    offer = { artworkId: h.artwork_id, amountPaise: h.amount };
    // The offer's work is the only line; put it in the cart so the normal checks and locks apply.
    await client.query(`insert into cart_items (user_id, artwork_id) values ($1, $2) on conflict do nothing`, [buyer.id, offer.artworkId]);
    onlyArtworkId = offer.artworkId;
  }

  // Lock the artworks in a stable order: two overlapping carts cannot deadlock.
  const { rows } = await client.query<{
    artwork_id: string;
    curator_user_id: string | null;
    seller_id: string;
    title: string;
    image: string | null;
    status: string;
    is_public: boolean;
    seller_published: boolean | null;
    price: number | null;
    test_listing: boolean;
    exhibition_locked: boolean;
    blocked: boolean;
    seller_verified: boolean;
    consignment_id: string | null;
    gallery_user_id: string | null;
    commission_bps: number | null;
  }>(
    `select c.artwork_id, c.curator_user_id, a."userId" as seller_id, a.title, a."imageUrl" as image, a.status,
            a."isPublic" as is_public, p.published as seller_published, a.price_paise as price, a.is_test_listing as test_listing,
            ${EXHIBITION_LOCKED_SQL} as exhibition_locked, ${BLOCKED_SQL} as blocked, ${SELLER_VERIFIED_SQL} as seller_verified,
            fac.consignment_id, fac.gallery_user_id, fac.commission_bps
     from cart_items c
     join artworks a on a.id = c.artwork_id
     left join artist_profiles p on p."userId" = a."userId"
     ${activeFacilitatorJoin("$1")}
     where c.user_id = $1 and ($2::text is null or c.artwork_id = $2)
     order by a.id
     for update of a`,
    [buyer.id, onlyArtworkId]
  );
  if (rows.length === 0) throw new PreconditionError("Your cart is empty.");

  const checked = rows.map((r) => {
    const artwork = {
      sellerId: r.seller_id,
      status: r.status,
      isPublic: r.is_public,
      sellerPublished: Boolean(r.seller_published),
      pricePaise: r.price,
      exhibitionLocked: r.exhibition_locked,
      blocked: r.blocked,
      sellerIdentityVerified: r.seller_verified,
    };
    return { r, artwork, issue: classifyCartRow({ artworkId: r.artwork_id, artwork }, buyer.id) };
  });
  // BE-3.06: checkout is where a primary sale is decided, so the gate's
  // verdict on every line goes to the policy log, allowed or refused.
  await Promise.all(
    checked.map(({ r, artwork }) =>
      logPolicyDecision({
        gate: "canPrimarySell",
        subjectType: "artwork",
        subjectId: r.artwork_id,
        actorId: buyer.id,
        decision: primarySaleDecision(artwork),
        inputs: { sellerIdentityVerified: artwork.sellerIdentityVerified, status: artwork.status, isPublic: artwork.isPublic, blocked: artwork.blocked, pricePaise: artwork.pricePaise },
      })
    )
  );
  const problems = checked.filter((x) => x.issue);
  if (problems.length > 0) {
    throw new PreconditionError(
      `Some items can't be bought right now: ${problems.map((p) => `${p.r.title} (${ISSUE_MESSAGES[p.issue!]})`).join("; ")} Remove them from your cart to continue.`
    );
  }

  const settings = await getMarketplaceSettings(client);
  const policy = await getOpenCommissionSplit(client);
  const lines: CartLine[] = rows.map((r) => ({
    artworkId: r.artwork_id,
    sellerId: r.seller_id,
    unitPricePaise: offer && r.artwork_id === offer.artworkId ? offer.amountPaise : r.price!,
    curatorUserId: r.curator_user_id,
    // §A15: the facilitator is recorded on the order from the work's active consignment.
    facilitator: facilitatorFromRow(r),
    // 0139: a seller group of test listings only ships nothing (sellerShippingPaise).
    testListing: r.test_listing,
  }));
  const groups = groupBySeller(lines, policy.split, settings.flatShippingPaise);
  const totals = checkoutTotals(groups);
  if (totals.totalPaise > settings.maxOrderPaise) {
    throw new PreconditionError("This order is above the maximum we can take online. Please contact us to buy these works.");
  }

  const orderId = newId("ord");
  const seq = await client.query<{ n: string }>(`select nextval('orders_number_seq')::text as n`);
  const orderNumber = `AW-${new Date().getFullYear()}-${seq.rows[0].n.padStart(6, "0")}`;
  const expiresAt = new Date(Date.now() + settings.checkoutHoldMinutes * 60_000);

  await client.query(
    `insert into orders (id, order_number, buyer_id, buyer_email, buyer_phone, status, subtotal_paise, shipping_paise, gst_paise,
                         total_paise, shipping_address, idempotency_key, expires_at)
     values ($1, $2, $3, $4, $5, 'pending_payment', $6, $7, 0, $8, $9, $10, $11)`,
    [orderId, orderNumber, buyer.id, buyer.email, address.phone, totals.subtotalPaise, totals.shippingPaise, totals.totalPaise, JSON.stringify(address), idempotencyKey, expiresAt]
  );
  await recordOrderEvent(client, { orderId, sellerOrderId: null, from: null, to: "pending_payment", actorId: buyer.id, note: offer ? "Checkout started for an accepted offer" : "Checkout started" });
  if (offerId) {
    const used = await client.query(`update artwork_offers set used_order_id = $2 where id = $1 and used_order_id is null`, [offerId, orderId]);
    if (used.rowCount !== 1) throw new PreconditionError("This offer was just used. Please try again.");
  }

  const titles = new Map(rows.map((r) => [r.artwork_id, r]));
  for (const g of groups) {
    const soId = newId("sord");
    await client.query(
      `insert into seller_orders (id, order_id, seller_id, status, subtotal_paise, shipping_paise, total_paise,
                                  platform_fee_paise, curator_fee_paise, facilitator_fee_paise, seller_net_paise, commission_policy_version_id)
       values ($1, $2, $3, 'pending_payment', $4, $5, $6, $7, $8, $9, $10, $11)`,
      [soId, orderId, g.sellerId, g.subtotalPaise, g.shippingPaise, g.totalPaise, g.platformFeePaise, g.curatorFeePaise, g.facilitatorFeePaise, g.sellerNetPaise, policy.id]
    );
    await recordOrderEvent(client, { orderId, sellerOrderId: soId, from: null, to: "pending_payment", actorId: buyer.id });
    for (const l of g.lines) {
      const src = titles.get(l.artworkId)!;
      await client.query(
        `insert into order_items (id, order_id, seller_order_id, artwork_id, seller_id, title_snapshot, image_snapshot, unit_price_paise,
                                  platform_fee_paise, curator_user_id, curator_fee_paise, facilitator_user_id, consignment_id,
                                  facilitator_fee_paise, seller_net_paise)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          newId("oit"), orderId, soId, l.artworkId, l.sellerId, src.title, src.image, l.unitPricePaise, l.platformFeePaise,
          l.curatorUserId, l.curatorFeePaise, l.facilitator?.userId ?? null, l.facilitator?.consignmentId ?? null,
          l.facilitatorFeePaise, l.sellerNetPaise,
        ]
      );
    }
  }

  // The oversell guard: only a work still `available` can be reserved. The
  // partial unique index on order_items(artwork_id) where active backs this up.
  const reserved = await client.query(
    `update artworks set status = 'reserved', "updatedAt" = now() where id = any($1::text[]) and status = 'available'`,
    [rows.map((r) => r.artwork_id)]
  );
  if (reserved.rowCount !== rows.length) {
    throw new PreconditionError("One of these works was just taken by another buyer. Review your cart and try again.");
  }

  return { orderId, orderNumber, totalPaise: totals.totalPaise, providerOrderId: null, reused: false, status: "pending_payment" };
}

/**
 * Release a pending (unpaid) order: its works go back on sale and every
 * sub-order is closed. `to` is `expired` for the sweep and `cancelled` when the
 * buyer backs out. Safe to call twice: only a still-pending order is touched.
 */
export async function releasePendingOrder(
  client: PoolClient,
  orderId: string,
  to: "expired" | "cancelled",
  actor: { kind: "system" | "buyer"; id: string | null }
): Promise<boolean> {
  const o = await client.query<{ status: string }>(`select status from orders where id = $1 for update`, [orderId]);
  if (o.rows[0]?.status !== "pending_payment") return false;
  const sos = await client.query<{ id: string }>(`select id from seller_orders where order_id = $1 order by id`, [orderId]);
  for (const so of sos.rows) {
    await transitionSellerOrder(client, so.id, to, { actor: actor.kind, actorId: actor.id, note: to === "expired" ? "Checkout hold expired" : "Buyer cancelled checkout" });
    await releaseArtworks(client, so.id);
  }
  await client.query(`update orders set status = $2, updated_at = now() where id = $1`, [orderId, to]);
  // An unpaid checkout that lapses gives its accepted offer back (the pay window still applies).
  await client.query(`update artwork_offers set used_order_id = null where used_order_id = $1`, [orderId]);
  await recordOrderEvent(client, { orderId, sellerOrderId: null, from: "pending_payment", to, actorId: actor.id });
  return true;
}

/** Expire unpaid checkouts past their hold. Cheap, and run opportunistically before every new checkout. */
export async function expireOverdueCheckouts(client: PoolClient, limit = 50): Promise<number> {
  const { rows } = await client.query<{ id: string }>(
    `select id from orders where status = 'pending_payment' and expires_at < now() order by expires_at limit $1 for update skip locked`,
    [limit]
  );
  let n = 0;
  for (const { id } of rows) if (await releasePendingOrder(client, id, "expired", { kind: "system", id: null })) n += 1;
  return n;
}
