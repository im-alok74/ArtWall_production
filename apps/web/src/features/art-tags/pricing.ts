import { applyBp, assertPaise } from "@/features/physical-wall/money";

/**
 * ArtTag hardware prices (Bible §9, §13). Integer paise throughout, like every
 * other money path (DB-2.08); the bulk discount goes through `applyBp`, which
 * rounds half up with integer maths only.
 *
 * These are the Bible's list prices, before GST. No GST rate is applied here:
 * the repo's GST helper (physical-wall/gst.ts) covers wall rental, and the rate
 * for tag hardware is not set anywhere in the Bible, so the quote says
 * "plus GST" rather than inventing a number.
 */

export const TAG_PRODUCTS = {
  art_qr: { label: "ArtQR Holographic", unitPaise: 4_900, binding: "B1" },
  art_tag: { label: "ArtTag NTAG424 DNA TT", unitPaise: 15_000, binding: "B2" },
  frame_lite: { label: "ArtFrame Lite", unitPaise: 35_000, binding: "B3" },
  frame_pro: { label: "ArtFrame Pro", unitPaise: 200_000, binding: "B3" },
  frame_venue: { label: "ArtFrame Venue", unitPaise: 800_000, binding: "B3" },
} as const;

export type TagProduct = keyof typeof TAG_PRODUCTS;
export const TAG_PRODUCT_IDS = Object.keys(TAG_PRODUCTS) as TagProduct[];

/** Bible §9: 10+ = 10% off, 50+ = 20% off. Highest tier first. */
export const BULK_TIERS: readonly { minQuantity: number; discountBps: number }[] = [
  { minQuantity: 50, discountBps: 2_000 },
  { minQuantity: 10, discountBps: 1_000 },
];

/** A quote is a planning aid, not an order: far beyond any real studio's needs is a typo. */
export const MAX_QUOTE_QUANTITY = 10_000;

export interface TagQuote {
  product: TagProduct;
  quantity: number;
  unitPaise: number;
  subtotalPaise: number;
  discountBps: number;
  discountPaise: number;
  /** Before GST. */
  totalPaise: number;
}

export function isTagProduct(value: unknown): value is TagProduct {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TAG_PRODUCTS, value);
}

/** The bulk discount, in basis points, for an order of `quantity` of one product. */
export function bulkDiscountBps(quantity: number): number {
  return BULK_TIERS.find((tier) => quantity >= tier.minQuantity)?.discountBps ?? 0;
}

export function quoteTags(product: TagProduct, quantity: number): TagQuote {
  if (!isTagProduct(product)) throw new RangeError(`Unknown tag product: ${String(product)}`);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUOTE_QUANTITY) {
    throw new RangeError(`Quantity must be a whole number from 1 to ${MAX_QUOTE_QUANTITY}`);
  }
  const unitPaise = TAG_PRODUCTS[product].unitPaise;
  const subtotalPaise = unitPaise * quantity;
  assertPaise(subtotalPaise);
  const discountBps = bulkDiscountBps(quantity);
  const discountPaise = applyBp(subtotalPaise, discountBps);
  return {
    product,
    quantity,
    unitPaise,
    subtotalPaise,
    discountBps,
    discountPaise,
    totalPaise: subtotalPaise - discountPaise,
  };
}
