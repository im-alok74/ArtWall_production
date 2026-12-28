import "server-only";

import { activeFacilitatorJoin, facilitatorFromRow } from "@/features/consignments/consignment";
import { BLOCKED_SQL, classifyCartRow, EXHIBITION_LOCKED_SQL, ISSUE_MESSAGES, SELLER_VERIFIED_SQL, type CartIssue } from "@/features/orders/cart-rules";
import { checkoutTotals, groupBySeller, type SellerGroup } from "@/features/orders/money";
import { getMarketplaceSettings, getOpenCommissionSplit } from "@/features/orders/settings";
import { canViewCollection } from "@/features/collections/policy";
import { pool } from "@/lib/db/index";

interface RawCartRow {
  artwork_id: string;
  curator_user_id: string | null;
  exhibition_locked: boolean;
  blocked: boolean | null;
  seller_verified: boolean | null;
  title: string | null;
  image: string | null;
  seller_id: string | null;
  seller_name: string | null;
  status: string | null;
  is_public: boolean | null;
  seller_published: boolean | null;
  price: number | null;
  test_listing: boolean | null;
  held_by: string | null;
  consignment_id: string | null;
  gallery_user_id: string | null;
  commission_bps: number | null;
}

export interface CartLineView {
  artworkId: string;
  title: string;
  imageUrl: string | null;
  sellerId: string | null;
  sellerName: string | null;
  pricePaise: number | null;
  curatorUserId: string | null;
  /** §A15: the consigning gallery, priced into the split the same way checkout does. */
  facilitator: ReturnType<typeof facilitatorFromRow>;
  /** Why this line cannot be bought right now, if it can't. */
  issue: CartIssue | null;
  issueMessage: string | null;
  /** The buyer's own unpaid order that is holding this work, if that is why. */
  heldByOrder: string | null;
  /** An admin test listing (0139): priced into the cart with no shipping, as checkout does. */
  testListing: boolean;
}

export interface CartView {
  lines: CartLineView[];
  /** Per-seller breakdown of the buyable lines only. */
  groups: SellerGroup[];
  totals: { subtotalPaise: number; shippingPaise: number; gstPaise: number; totalPaise: number };
  hasIssues: boolean;
  overLimit: boolean;
  maxOrderPaise: number;
}

/** SQL: order number of the buyer's ($1) unpaid checkout holding artwork `col`. */
const ownHoldSql = (col: string) =>
  `(select o.order_number from order_items i join orders o on o.id = i.order_id
    where i.artwork_id = ${col} and o.buyer_id = $1 and o.status = 'pending_payment' limit 1)`;

export async function findOwnHold(buyerId: string, artworkId: string): Promise<string | null> {
  const { rows } = await pool.query<{ held_by: string | null }>(`select ${ownHoldSql("$2")} as held_by`, [buyerId, artworkId]);
  return rows[0]?.held_by ?? null;
}

const OWN_HOLD_MESSAGE = "Held by your own unfinished checkout. Finish or cancel it from your orders.";

/**
 * The cart as the buyer sees it, priced and checked against the database right
 * now. `onlyArtworkId` narrows it to one line ("Buy now").
 */
export async function loadCart(buyerId: string, onlyArtworkId: string | null = null): Promise<CartView> {
  const { rows } = await pool.query<RawCartRow>(
    `select c.artwork_id, c.curator_user_id, a.title, a."imageUrl" as image, a."userId" as seller_id,
            p."displayName" as seller_name, a.status, a."isPublic" as is_public, p.published as seller_published, a.price_paise as price,
            a.is_test_listing as test_listing,
            ${EXHIBITION_LOCKED_SQL} as exhibition_locked, ${BLOCKED_SQL} as blocked, ${SELLER_VERIFIED_SQL} as seller_verified,
            ${ownHoldSql("c.artwork_id")} as held_by,
            fac.consignment_id, fac.gallery_user_id, fac.commission_bps
     from cart_items c
     left join artworks a on a.id = c.artwork_id
     left join artist_profiles p on p."userId" = a."userId"
     ${activeFacilitatorJoin("$1")}
     where c.user_id = $1 and ($2::text is null or c.artwork_id = $2)
     order by c.added_at`,
    [buyerId, onlyArtworkId]
  );
  const lines: CartLineView[] = rows.map((r) => {
    const issue = classifyCartRow(
      {
        artworkId: r.artwork_id,
        artwork: r.seller_id
          ? { sellerId: r.seller_id, status: r.status ?? "", isPublic: Boolean(r.is_public), sellerPublished: Boolean(r.seller_published), pricePaise: r.price, exhibitionLocked: Boolean(r.exhibition_locked), blocked: Boolean(r.blocked), sellerIdentityVerified: Boolean(r.seller_verified) }
          : null,
      },
      buyerId
    );
    return {
      artworkId: r.artwork_id,
      title: r.title ?? "Removed work",
      imageUrl: r.image,
      sellerId: r.seller_id,
      sellerName: r.seller_name,
      pricePaise: r.price,
      curatorUserId: r.curator_user_id,
      facilitator: facilitatorFromRow(r),
      issue,
      issueMessage: issue === "reserved" && r.held_by ? OWN_HOLD_MESSAGE : issue ? ISSUE_MESSAGES[issue] : null,
      heldByOrder: issue === "reserved" ? r.held_by : null,
      testListing: Boolean(r.test_listing),
    };
  });

  const settings = await getMarketplaceSettings();
  const buyable = lines.filter((l) => !l.issue);
  let groups: SellerGroup[] = [];
  if (buyable.length > 0) {
    const policy = await getOpenCommissionSplit().catch(() => null);
    if (policy) {
      groups = groupBySeller(
        buyable.map((l) => ({ artworkId: l.artworkId, sellerId: l.sellerId!, unitPricePaise: l.pricePaise!, curatorUserId: l.curatorUserId, facilitator: l.facilitator, testListing: l.testListing })),
        policy.split,
        settings.flatShippingPaise
      );
    }
  }
  const totals = checkoutTotals(groups);
  return {
    lines,
    groups,
    totals,
    hasIssues: lines.some((l) => l.issue),
    overLimit: totals.totalPaise > settings.maxOrderPaise,
    maxOrderPaise: settings.maxOrderPaise,
  };
}

export interface AddResult {
  added: number;
  alreadyInCart: number;
  skipped: { artworkId: string; title: string; reason: string }[];
}

/**
 * Add works to a buyer's cart, skipping (and reporting) any that cannot be
 * bought. `curatorUserId` is only ever derived server-side from a public
 * curator collection, never accepted from the browser.
 */
export async function addArtworksToCart(
  buyerId: string,
  artworkIds: string[],
  attribution: { curatorUserId: string | null; collectionId: string | null } = { curatorUserId: null, collectionId: null }
): Promise<AddResult> {
  const result: AddResult = { added: 0, alreadyInCart: 0, skipped: [] };
  if (artworkIds.length === 0) return result;
  const { rows } = await pool.query<{
    id: string; title: string; seller_id: string; status: string; is_public: boolean; seller_published: boolean | null; price: number | null; exhibition_locked: boolean; blocked: boolean; seller_verified: boolean;
  }>(
    `select a.id, a.title, a."userId" as seller_id, a.status, a."isPublic" as is_public, p.published as seller_published, a.price_paise as price,
            ${EXHIBITION_LOCKED_SQL} as exhibition_locked, ${BLOCKED_SQL} as blocked, ${SELLER_VERIFIED_SQL} as seller_verified
     from artworks a left join artist_profiles p on p."userId" = a."userId" where a.id = any($1::text[])`,
    [artworkIds]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const artworkId of artworkIds) {
    const r = byId.get(artworkId);
    const issue = classifyCartRow(
      {
        artworkId,
        artwork: r ? { sellerId: r.seller_id, status: r.status, isPublic: r.is_public, sellerPublished: Boolean(r.seller_published), pricePaise: r.price, exhibitionLocked: r.exhibition_locked, blocked: r.blocked, sellerIdentityVerified: r.seller_verified } : null,
      },
      buyerId
    );
    if (issue) {
      const own = issue === "reserved" && (await findOwnHold(buyerId, artworkId));
      result.skipped.push({ artworkId, title: r?.title ?? "Unknown work", reason: own ? OWN_HOLD_MESSAGE : ISSUE_MESSAGES[issue] });
      continue;
    }
    const ins = await pool.query(
      `insert into cart_items (user_id, artwork_id, curator_user_id, source_collection_id) values ($1, $2, $3, $4)
       on conflict (user_id, artwork_id) do nothing`,
      [buyerId, artworkId, attribution.curatorUserId, attribution.collectionId]
    );
    if (ins.rowCount) result.added += 1;
    else result.alreadyInCart += 1;
  }
  return result;
}

/** Everything in a collection the viewer is allowed to see, with the curator to credit (public curator collections only). */
export async function resolveCollectionForCart(
  collectionId: string,
  buyerId: string
): Promise<{ artworkIds: string[]; attribution: { curatorUserId: string | null; collectionId: string } } | null> {
  const { rows } = await pool.query<{ owner_id: string; type: string; visibility: "public" | "private"; curator_active: boolean }>(
    `select c.owner_id, c.type, c.visibility,
            exists (select 1 from curators k where k.user_id = c.owner_id and k.status = 'active') as curator_active
     from collections c where c.id = $1`,
    [collectionId]
  );
  const c = rows[0];
  if (!c || !canViewCollection({ visibility: c.visibility, actorId: buyerId, ownerId: c.owner_id }).allow) return null;
  const items = await pool.query<{ artwork_id: string }>(
    `select artwork_id from collection_artworks where collection_id = $1 order by position, added_at`,
    [collectionId]
  );
  const credited = c.type === "CURATOR" && c.visibility === "public" && c.curator_active && c.owner_id !== buyerId;
  return {
    artworkIds: items.rows.map((r) => r.artwork_id),
    attribution: { curatorUserId: credited ? c.owner_id : null, collectionId },
  };
}
