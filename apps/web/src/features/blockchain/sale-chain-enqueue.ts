import "server-only";

import type { PoolClient } from "pg";

import { enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { buildSaleChainWrites, buildTransferWrite, type SaleItem } from "@/features/blockchain/sale-chain";

/** Off by default: nothing is queued (and chain_outbox, migration 0090, is not touched) until this is "true". */
export const chainOutboxEnabled = () => process.env.CHAIN_OUTBOX_ENABLED === "true";

/**
 * Queue the chain writes for a released seller order. Runs inside the release
 * transaction, so the money release and its chain record commit or roll back
 * together. Re-running (a replayed release) is a no-op: the idempotency keys
 * are the on-chain ids.
 */
export async function enqueueSaleChainWrites(client: PoolClient, sellerOrderId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const royaltyBps = Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400);
  const { rows } = await client.query<{
    id: string; artwork_id: string; seller_id: string; title_snapshot: string;
    unit_price_paise: number; platform_fee_paise: number; curator_fee_paise: number;
  }>(
    `select id, artwork_id, seller_id, title_snapshot, unit_price_paise, platform_fee_paise, curator_fee_paise
     from order_items where seller_order_id = $1 and artwork_id is not null order by id`,
    [sellerOrderId],
  );
  const query = (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);
  // The buyer's proven wallet, if any. No wallet = the artwork stays with the artist's pseudonym owner.
  const { rows: w } = await client.query<{ wallet_address: string | null }>(
    `select coalesce(u.wallet_address, ap.wallet_address) as wallet_address from seller_orders so
       join orders o on o.id = so.order_id
       left join "user" u on u.id = o.buyer_id
       left join artist_profiles ap on ap."userId" = o.buyer_id
      where so.id = $1`,
    [sellerOrderId],
  );
  const buyerWallet = w[0]?.wallet_address ?? null;
  let n = 0;
  for (const r of rows) {
    const item: SaleItem = {
      orderItemId: r.id, artworkId: r.artwork_id, sellerId: r.seller_id, title: r.title_snapshot,
      unitPricePaise: Number(r.unit_price_paise), platformFeePaise: Number(r.platform_fee_paise), curatorFeePaise: Number(r.curator_fee_paise),
    };
    for (const w of buildSaleChainWrites(item, royaltyBps)) {
      await enqueueChainWrite(query, w);
      n++;
    }
    if (buyerWallet) {
      await enqueueChainWrite(query, buildTransferWrite(r.id, r.artwork_id, buyerWallet));
      n++;
    }
  }
  return n;
}
