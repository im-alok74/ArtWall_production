import { SAMPLE_ARTWORK_SQL, SAMPLE_WORK_MESSAGE } from "@/features/marketplace/sample-accounts";
import { canPrimarySell, type Decision, type ReasonCode } from "@/features/policy/engine";

/**
 * Cart staleness rules. Pure.
 *
 * A cart can sit for days; the work in it can be sold, reserved by someone
 * mid-checkout, unpublished, repriced to nothing, or the artist's profile
 * hidden. The cart shows these as flagged lines and checkout refuses to
 * proceed until they are removed (`removeUnavailableFromCart`), never
 * silently drops them and never charges for them.
 */

export type CartIssue =
  | "missing"
  | "sample"
  | "own_work"
  | "sold"
  | "reserved"
  | "unavailable"
  | "unpublished"
  | "on_exhibition"
  | "seller_unpublished"
  | "seller_unverified"
  | "unpriced"
  | "blocked";

export interface CartRow {
  artworkId: string;
  /** null when the artwork row no longer exists. */
  artwork: null | {
    sellerId: string;
    /** Legacy artworks.status: available | reserved | sold | ... */
    status: string;
    isPublic: boolean;
    sellerPublished: boolean;
    pricePaise: number | null;
    /** On (or headed to) an exhibition and demand has not unlocked a sale. */
    exhibitionLocked?: boolean;
    /** A live staff block (artwork_blocks, 0092). */
    blocked?: boolean;
    /** The seller's user.identity_verified. Bible §2: an unverified artist cannot primary-sell. */
    sellerIdentityVerified: boolean;
    /** A showcase sample work or seller (features/marketplace/sample-accounts.ts). Never for sale. */
    sellerIsSample: boolean;
  };
}

export const ISSUE_MESSAGES: Record<CartIssue, string> = {
  missing: "This work is no longer on ArtWall.",
  sample: SAMPLE_WORK_MESSAGE,
  own_work: "You cannot buy your own work.",
  sold: "Sold.",
  reserved: "Another buyer is checking out with this work right now.",
  unavailable: "No longer for sale.",
  unpublished: "No longer listed.",
  on_exhibition: "This work is on exhibition and not for sale.",
  seller_unpublished: "The artist's profile is not public right now.",
  seller_unverified: "The artist has not finished identity verification, so this work cannot be bought yet.",
  unpriced: "This work has no price.",
  blocked: "This work is not available.",
};

/** SQL form of `exhibitionLocked` (Bible §14/§42) for an artworks row aliased `a`. */
export const EXHIBITION_LOCKED_SQL = `(a.exhibition_status in ('scheduled', 'on_display')
  and not exists (select 1 from demand_aggregates d where d.artwork_id = a.id and d.threshold_crossed_at is not null))`;

/** SQL form of `blocked` for an artworks row aliased `a`. */
export const BLOCKED_SQL = `exists (select 1 from artwork_blocks b where b.artwork_id = a.id and b.lifted_at is null)`;

/** SQL form of `sellerIsSample` for an artworks row aliased `a`. */
export const SELLER_SAMPLE_SQL = SAMPLE_ARTWORK_SQL;

/** SQL form of `sellerIdentityVerified` for an artworks row aliased `a`. */
export const SELLER_VERIFIED_SQL = `coalesce((select su.identity_verified from "user" su where su.id = a."userId"), false)`;

/**
 * The PolicyEngine's primary-sale gate (Bible §2 matrix, rules 5, 25, 26) for
 * one cart line. The trust dimensions other than identity do not take part in
 * a first-hand sale, so they are passed as false: no COA, blockchain record or
 * exhibition is needed to sell primary.
 */
export function primarySaleDecision(a: NonNullable<CartRow["artwork"]>): Decision {
  return canPrimarySell({
    trust: {
      identityVerified: a.sellerIdentityVerified,
      physicalBindingVerified: false,
      blockchainAnchored: false,
      coaIssued: false,
      curationApproved: false,
    },
    isPublished: a.isPublic,
    artworkBlocked: Boolean(a.blocked),
    availability: a.status,
    hasPrice: a.pricePaise !== null && Number.isSafeInteger(a.pricePaise) && a.pricePaise > 0,
    sampleAccount: a.sellerIsSample,
  });
}

/**
 * The first reason this line cannot be bought, or null when it can.
 *
 * The gate itself is canPrimarySell; this only picks which of its reasons to
 * show first, and adds the cart's own checks the engine does not model (own
 * work, exhibition lock, the artist's profile being hidden). The order is the
 * most useful message first: a sold work says "Sold", not "No longer listed".
 */
export function classifyCartRow(row: CartRow, buyerId: string): CartIssue | null {
  const a = row.artwork;
  if (!a) return "missing";
  const { reasons } = primarySaleDecision(a);
  const refused = (code: ReasonCode) => reasons.includes(code);
  // First: a sample is never for sale, so "Sold" or "Reserved" on one would
  // only suggest that it once was.
  if (refused("SAMPLE_ACCOUNT")) return "sample";
  if (refused("ARTWORK_BLOCKED")) return "blocked";
  if (a.sellerId === buyerId) return "own_work";
  if (refused("NOT_AVAILABLE")) {
    if (a.status === "sold") return "sold";
    if (a.status === "reserved") return "reserved";
    return "unavailable";
  }
  if (refused("ARTWORK_NOT_PUBLISHED")) return "unpublished";
  if (a.exhibitionLocked) return "on_exhibition";
  if (!a.sellerPublished) return "seller_unpublished";
  if (refused("IDENTITY_NOT_VERIFIED")) return "seller_unverified";
  if (refused("NO_PRICE")) return "unpriced";
  return null;
}
