import "server-only";

import { offerPayDeadline, offerPayState } from "@/features/offers/rules";
import { sellerShippingPaise } from "@/features/orders/money";
import { getMarketplaceSettings } from "@/features/orders/settings";
import { pool } from "@/lib/db/index";

export interface PayableOffer {
  offerId: string;
  artworkId: string;
  title: string;
  amountPaise: number;
  shippingPaise: number;
  payUntil: Date;
}

/** The buyer's own accepted, unused offer still inside its pay window; null otherwise. Display only: checkout re-checks. */
export async function getPayableOffer(buyerId: string, offerId: string): Promise<PayableOffer | null> {
  const { rows } = await pool.query<{ artwork_id: string; title: string; test_listing: boolean; status: string; responded_at: Date | null; used_order_id: string | null; amount: number }>(
    `select a.id as artwork_id, a.title, a.is_test_listing as test_listing, h.status, h.responded_at, h.used_order_id,
            (select m.offer_amount_paise from artwork_offers m where m.thread_id = h.thread_id order by m.round desc limit 1) as amount
     from artwork_offers h join artworks a on a.id = h.artwork_id
     where h.id = $1 and h.round = 0 and h.buyer_id = $2`,
    [offerId, buyerId]
  );
  const r = rows[0];
  if (!r || !r.responded_at || offerPayState({ status: r.status, respondedAt: r.responded_at, usedOrderId: r.used_order_id }) !== "pay") return null;
  const settings = await getMarketplaceSettings();
  return { offerId, artworkId: r.artwork_id, title: r.title, amountPaise: r.amount, shippingPaise: sellerShippingPaise([{ testListing: r.test_listing }], settings.flatShippingPaise), payUntil: offerPayDeadline(r.responded_at) };
}
