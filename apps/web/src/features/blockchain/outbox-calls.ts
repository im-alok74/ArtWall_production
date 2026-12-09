import { parseAbi, type Address, type Hex } from "viem";
import { z } from "zod";

/**
 * What each outbox `kind` means on chain. Pure (no env, no network) so the
 * payload -> call mapping and the "already applied" revert detection are unit
 * tested. The submit/receipt plumbing is in outbox-chain.ts.
 */

export const registryAbi = parseAbi([
  "function registerArtwork(uint256 tokenId, address owner, bytes32 metadataHash, bytes32 nfcTagUidHash, address royaltyReceiver, uint96 royaltyBps)",
  "function transferOwnership(uint256 tokenId, address to)",
  "error ArtworkAlreadyExists(uint256 tokenId)",
]);

export const distributorAbi = parseAbi([
  "function recordSettlement(bytes32 saleId, uint256 artworkTokenId, uint256 amountMinor, uint8 saleType, uint256 wallSlotId, (uint16 platformBps, uint16 artistBps, uint16 wallOwnerBps, uint16 curatorBps, uint16 originalArtistBps) bps)",
  "error SaleAlreadyDistributed(bytes32 saleId)",
]);

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const uint = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
const bps = z.number().int().min(0).max(10_000);

export const settlementPayload = z.object({
  saleId: hex32,
  artworkTokenId: uint,
  amountMinor: uint,
  saleType: z.enum(["primary", "secondary"]),
  wallSlotId: uint.default(0n),
  bps: z.object({
    platformBps: bps,
    artistBps: bps,
    wallOwnerBps: bps,
    curatorBps: bps,
    originalArtistBps: bps,
  }),
});

export const artworkRegisterPayload = z.object({
  artworkId: z.string().optional(), // off-chain id; read by the indexer, never sent to the chain
  tokenId: uint,
  owner: addr,
  metadataHash: hex32,
  nfcTagUidHash: hex32.default(`0x${"0".repeat(64)}`),
  royaltyReceiver: addr,
  royaltyBps: z.number().int().min(0).max(1000),
});

export const ownershipTransferPayload = z.object({
  tokenId: uint,
  to: addr,
});

export const OUTBOX_KINDS = ["settlement", "artwork_register", "ownership_transfer"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export interface ContractAddresses {
  artworkRegistry: Address;
  revenueDistributor: Address;
}

export type PreparedCall = {
  address: Address;
  abi: typeof registryAbi | typeof distributorAbi;
  functionName: "registerArtwork" | "recordSettlement" | "transferOwnership";
  args: readonly unknown[];
  /** Revert names that mean "the chain already has this id" (success, not failure). */
  alreadyAppliedErrors: string[];
};

/** Throws a ZodError on a bad payload: the caller dead-letters it, it can never succeed. */
export function prepareCall(kind: string, payload: unknown, a: ContractAddresses): PreparedCall {
  if (kind === "settlement") {
    const p = settlementPayload.parse(payload);
    return {
      address: a.revenueDistributor,
      abi: distributorAbi,
      functionName: "recordSettlement",
      args: [p.saleId as Hex, p.artworkTokenId, p.amountMinor, p.saleType === "primary" ? 0 : 1, p.wallSlotId, p.bps],
      alreadyAppliedErrors: ["SaleAlreadyDistributed"],
    };
  }
  if (kind === "artwork_register") {
    const p = artworkRegisterPayload.parse(payload);
    return {
      address: a.artworkRegistry,
      abi: registryAbi,
      functionName: "registerArtwork",
      args: [p.tokenId, p.owner as Address, p.metadataHash as Hex, p.nfcTagUidHash as Hex, p.royaltyReceiver as Address, BigInt(p.royaltyBps)],
      alreadyAppliedErrors: ["ArtworkAlreadyExists"],
    };
  }
  if (kind === "ownership_transfer") {
    const p = ownershipTransferPayload.parse(payload);
    // No "already applied" revert exists for a transfer; replays are stopped by the idempotency key (`transfer:<orderItemId>`).
    return { address: a.artworkRegistry, abi: registryAbi, functionName: "transferOwnership", args: [p.tokenId, p.to as Address], alreadyAppliedErrors: [] };
  }
  throw new Error(`unknown outbox kind: ${kind}`);
}

/** viem wraps a custom-error revert in a cause chain; find its errorName. */
export function revertName(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 8 && e && typeof e === "object"; i++) {
    const o = e as { data?: { errorName?: string }; errorName?: string; cause?: unknown };
    const name = o.data?.errorName ?? o.errorName;
    if (typeof name === "string") return name;
    e = o.cause;
  }
  return null;
}

export function isAlreadyApplied(err: unknown, names: string[]): boolean {
  const n = revertName(err);
  return n !== null && names.includes(n);
}
