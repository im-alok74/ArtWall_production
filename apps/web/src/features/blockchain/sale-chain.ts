import { keccak256, toBytes } from "viem";

import { settlementPayload, artworkRegisterPayload, ownershipTransferPayload } from "@/features/blockchain/outbox-calls";

/**
 * Deterministic on-chain ids and payloads for a marketplace sale (audit Phase 4,
 * first slice). Pure: the same order item always yields the same ids, so the
 * outbox idempotency keys make a retried release a no-op.
 *
 * Phase 0 D-4: users have no wallets at launch, so an artist's on-chain "owner"
 * is a pseudonymous address derived from their user id. Nobody holds a key for
 * it; it only lets the chain tell owners apart without storing identity (§80).
 */

const h = (s: string) => keccak256(toBytes(s));

export function pseudonymAddress(userId: string): `0x${string}` {
  return `0x${h(`artwall:owner:v1:${userId}`).slice(-40)}`;
}
/** uint256 as a decimal string; zero is reserved by the registry. */
export function tokenIdFor(artworkId: string): string {
  return BigInt(h(`artwall:artwork:v1:${artworkId}`)).toString();
}
export function saleIdFor(orderItemId: string): `0x${string}` {
  return h(`artwall:sale:v1:${orderItemId}`);
}
export function metadataHashFor(artworkId: string, title: string): `0x${string}` {
  return h(`artwall:metadata:v1:${artworkId}:${title}`);
}

export interface SaleItem {
  orderItemId: string;
  artworkId: string;
  sellerId: string;
  title: string;
  unitPricePaise: number;
  platformFeePaise: number;
  curatorFeePaise: number;
}

/** Platform and curator floor to a bp; the artist takes the remainder so the legs always sum to 10_000. */
export function splitBps(item: Pick<SaleItem, "unitPricePaise" | "platformFeePaise" | "curatorFeePaise">) {
  const platformBps = Math.floor((item.platformFeePaise * 10_000) / item.unitPricePaise);
  const curatorBps = Math.floor((item.curatorFeePaise * 10_000) / item.unitPricePaise);
  return { platformBps, artistBps: 10_000 - platformBps - curatorBps, wallOwnerBps: 0, curatorBps, originalArtistBps: 0 };
}

export interface OutboxWrite {
  idempotencyKey: string;
  kind: "artwork_register" | "settlement" | "ownership_transfer";
  payload: unknown;
}

/** Hand the artwork to the buyer's linked wallet. Only called when the buyer has one; nobody gets a pseudonym owner here. */
export function buildTransferWrite(orderItemId: string, artworkId: string, buyerWallet: string): OutboxWrite {
  const payload = { tokenId: tokenIdFor(artworkId), to: buyerWallet };
  ownershipTransferPayload.parse(payload);
  return { idempotencyKey: `transfer:${orderItemId}`, kind: "ownership_transfer", payload };
}

/** Register the artwork (first sale) then record its settlement. Validated against the same schemas the worker uses. */
export function buildSaleChainWrites(item: SaleItem, royaltyBps: number): OutboxWrite[] {
  const tokenId = tokenIdFor(item.artworkId);
  const artist = pseudonymAddress(item.sellerId);
  const register = {
    artworkId: item.artworkId, // lets the indexer map the on-chain token back to the artwork
    tokenId,
    owner: artist,
    metadataHash: metadataHashFor(item.artworkId, item.title),
    royaltyReceiver: artist,
    royaltyBps,
  };
  const settlement = {
    saleId: saleIdFor(item.orderItemId),
    artworkTokenId: tokenId,
    amountMinor: String(item.unitPricePaise),
    saleType: "primary" as const,
    wallSlotId: 0,
    bps: splitBps(item),
  };
  artworkRegisterPayload.parse(register);
  settlementPayload.parse(settlement);
  return [
    { idempotencyKey: `artwork:${tokenId}`, kind: "artwork_register", payload: register },
    { idempotencyKey: `sale:${settlement.saleId}`, kind: "settlement", payload: settlement },
  ];
}
