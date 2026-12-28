import "server-only";

import type { PoolClient } from "pg";

import { enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { chainOutboxMisconfigured, NFC_BIND_DISABLED_MESSAGE } from "@/features/blockchain/startup-check";
import { PreconditionError } from "@/features/physical-wall/actions/shared";
import { artworkRegisterKey, buildNfcBindWrite, buildRegisterWrite, buildSaleChainWrites, buildTransferWrite, tokenIdFor, type SaleItem } from "@/features/blockchain/sale-chain";
import { committedRegisterWrite } from "@/features/blockchain/lazy-mint-register";
import { royaltyForRegistration } from "@/features/royalty/store";

/**
 * Off by default: nothing is queued (and chain_outbox, migration 0090, is not touched) until
 * CHAIN_OUTBOX_ENABLED is "true". Also off while a setting it needs is wrong (startup-check.ts).
 */
export const chainOutboxEnabled = () => process.env.CHAIN_OUTBOX_ENABLED === "true" && !chainOutboxMisconfigured(process.env);
const defaultRoyaltyBps = () => Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400);

/** Why a queued NFC bind cannot land as it is; the caller tells an admin after commit. */
export type NfcBindConflict =
  | { kind: "second-tag"; key: string } // the artwork already has a different chip queued: needs replaceNfcTag (rule 15)
  | { kind: "moved"; key: string; fromTokenId: string }; // this chip is already queued for another artwork

/**
 * Queue the chain record of an NFC tag bound to an artwork. Call inside the binding transaction.
 * Returns a conflict when the chain will refuse this bind as queued (a second chip for an artwork,
 * or a chip moved from another artwork); the caller must tell an admin once the transaction has committed.
 */
export async function enqueueNfcBindChainWrites(client: PoolClient, artworkId: string, tagUid: string): Promise<NfcBindConflict | null> {
  // The chain was meant to record this bind but cannot: refuse it, so the tag and the chain never disagree.
  if (chainOutboxMisconfigured(process.env)) throw new PreconditionError(NFC_BIND_DISABLED_MESSAGE);
  if (!chainOutboxEnabled()) return null;
  const { rows } = await client.query<{ userId: string; title: string }>(`select "userId", title from artworks where id = $1`, [artworkId]);
  if (!rows[0]) return null;
  const query = (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);
  const bind = buildNfcBindWrite(artworkId, tagUid, process.env.CHAIN_NFC_HASH_KEY ?? "");
  const { nfcTagUidHash } = bind.payload as { nfcTagUidHash: string };
  const tokenId = tokenIdFor(artworkId);
  const { rows: other } = await client.query(
    `select 1 from chain_outbox where kind = 'nfc_bind' and payload->>'tokenId' = $1 and idempotency_key <> $2 limit 1`,
    [tokenId, bind.idempotencyKey],
  );
  const { rows: moved } = await client.query<{ token_id: string }>(
    `select payload->>'tokenId' as token_id from chain_outbox
      where kind = 'nfc_bind' and lower(payload->>'nfcTagUidHash') = lower($1) and payload->>'tokenId' <> $2 limit 1`,
    [nfcTagUidHash, tokenId],
  );
  // §14: an artwork the artist committed to registers with the committed values (and proof),
  // as the sale and go-live paths do; otherwise with pseudonym defaults.
  const committed = await committedRegisterWrite(query, artworkId);
  const royalty = await royaltyForRegistration(query, artworkId, defaultRoyaltyBps());
  await enqueueChainWrite(query, committed ?? buildRegisterWrite(artworkId, rows[0].userId, rows[0].title, royalty.royaltyBps, royalty.receiverAddress));
  await enqueueChainWrite(query, bind);
  if (moved.length) return { kind: "moved", key: bind.idempotencyKey, fromTokenId: moved[0].token_id };
  if (other.length) return { kind: "second-tag", key: bind.idempotencyKey };
  return null;
}

interface ItemRow {
  id: string; artwork_id: string; seller_id: string; title_snapshot: string;
  unit_price_paise: number; platform_fee_paise: number; curator_fee_paise: number; facilitator_fee_paise: number;
}

const ITEM_COLUMNS = `id, artwork_id, seller_id, title_snapshot, unit_price_paise, platform_fee_paise, curator_fee_paise, facilitator_fee_paise`;

/** The artwork's registration (committed values if the artist committed, §14) and, unless `settleWithCuratorFeePaise` is null, its settlement with that curator fee. */
async function enqueueItemWrites(client: PoolClient, r: ItemRow, settleWithCuratorFeePaise: number | null): Promise<number> {
  const query = (text: string, params: unknown[]) => client.query(text, params).then((res) => res.rows);
  const item: SaleItem = {
    orderItemId: r.id, artworkId: r.artwork_id, sellerId: r.seller_id, title: r.title_snapshot,
    unitPricePaise: Number(r.unit_price_paise), platformFeePaise: Number(r.platform_fee_paise),
    curatorFeePaise: settleWithCuratorFeePaise ?? Number(r.curator_fee_paise),
  };
  // §14: an artwork the artist committed to registers with the committed values (and proof), not pseudonym defaults.
  const committed = await committedRegisterWrite(query, r.artwork_id);
  // 0110: an admin-approved royalty for this artwork, else the default.
  const royalty = await royaltyForRegistration(query, r.artwork_id, defaultRoyaltyBps());
  let n = 0;
  for (const w of buildSaleChainWrites(item, royalty.royaltyBps, royalty.receiverAddress)) {
    if (w.kind === "settlement" && settleWithCuratorFeePaise === null) continue;
    await enqueueChainWrite(query, w.kind === "artwork_register" && committed ? committed : w);
    n++;
  }
  return n;
}

/**
 * Queue the chain writes for a released seller order. Runs inside the release
 * transaction, so the money release and its chain record commit or roll back
 * together. Re-running (a replayed release) is a no-op: the idempotency keys
 * are the on-chain ids.
 *
 * §A15, rule 29: a work with a consigning gallery is not settled here. Its
 * gallery commission is still held, so the chain must not say the gallery was
 * paid yet: enqueueFacilitatorSettlement records the settlement once the
 * commission is paid (gallery share in curatorBps) or returned (to the artist).
 */
export async function enqueueSaleChainWrites(client: PoolClient, sellerOrderId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const { rows } = await client.query<ItemRow>(
    `select ${ITEM_COLUMNS} from order_items where seller_order_id = $1 and artwork_id is not null order by id`,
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
    const held = Number(r.facilitator_fee_paise) > 0;
    n += await enqueueItemWrites(client, r, held ? null : Number(r.curator_fee_paise));
    if (buyerWallet) {
      await enqueueChainWrite(query, buildTransferWrite(r.id, r.artwork_id, buyerWallet));
      n++;
    }
  }
  return n;
}

/**
 * Rule 30, §A15: the sale path above hands a work to the buyer only if they had a
 * wallet when escrow released. A buyer who links one later would otherwise stay
 * off chain for good, with the artist's pseudonym still the registry owner and a
 * consigned work's gallery commission held forever. So when a wallet is linked,
 * queue the transfer for every work this buyer owns that the chain still shows
 * with the artist.
 *
 * Owned means the same thing as at release: an active line of a completed
 * (escrow released) sub-order. 0066 allows one active line per artwork, so that
 * line is the work's current sale.
 * A delivered order still in escrow needs nothing here: its release reads the
 * wallet that is linked by then. Skipped: a work with no registration queued
 * (nothing on chain to hand over, and the transfer would wait on it forever)
 * and a work with a transfer already queued or done. The idempotency key is the
 * sale path's own (`transfer:<order item>`), so linking twice adds nothing.
 * Call inside the transaction that stores the wallet.
 */
export async function enqueueTransfersForLinkedWallet(client: PoolClient, buyerId: string, walletAddress: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const { rows } = await client.query<{ id: string; artwork_id: string }>(
    `select i.id, i.artwork_id
       from orders o
       join seller_orders so on so.order_id = o.id
       join order_items i on i.seller_order_id = so.id
      where o.buyer_id = $1 and i.active and i.artwork_id is not null and so.status = 'completed'
      order by so.completed_at nulls first, i.id`,
    [buyerId],
  );
  const query = (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);
  let n = 0;
  for (const r of rows) {
    const tokenId = tokenIdFor(r.artwork_id);
    const { rows: state } = await client.query<{ registered: boolean; moved: boolean }>(
      `select exists (select 1 from chain_outbox where idempotency_key = $1 and status <> 'dead') as registered,
              exists (select 1 from chain_outbox where kind = 'ownership_transfer' and payload->>'tokenId' = $2 and status <> 'dead') as moved`,
      [artworkRegisterKey(r.artwork_id), tokenId],
    );
    if (!state[0]?.registered || state[0]?.moved) continue;
    await enqueueChainWrite(query, buildTransferWrite(r.id, r.artwork_id, walletAddress));
    n++;
  }
  return n;
}

/**
 * §A15: record a consigned work's settlement once its gallery commission is
 * decided. Paid: the gallery's fee goes in the curator slot. Returned: it is the
 * artist's, so the artist takes it as the remainder. Inside the transaction that
 * resolves the commission.
 */
export async function enqueueFacilitatorSettlement(client: PoolClient, orderItemId: string, outcome: "paid" | "returned"): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const { rows } = await client.query<ItemRow>(`select ${ITEM_COLUMNS} from order_items where id = $1 and artwork_id is not null`, [orderItemId]);
  const r = rows[0];
  if (!r) return 0;
  const curator = Number(r.curator_fee_paise) + (outcome === "paid" ? Number(r.facilitator_fee_paise) : 0);
  return enqueueItemWrites(client, r, curator);
}
