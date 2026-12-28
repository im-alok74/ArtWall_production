import { formatINR } from "@/features/physical-wall/money";

/**
 * The shipping note shown beside an artwork's price, so the buyer sees the
 * charge on the artwork page (§16 artwork detail) instead of first meeting it
 * at checkout.
 *
 * `shippingPaise` is marketplace_settings.flat_shipping_paise, the same value
 * checkout passes to groupBySeller. It is charged once per artist in an order,
 * not once per work. Null when there is nothing extra to show: no asking price,
 * no shipping charge, or the setting could not be read.
 *
 * Pure, so it is safe in a client component too.
 */
export function shippingLine(pricePaise: number | null | undefined, shippingPaise: number | null | undefined): string | null {
  if (pricePaise == null || pricePaise <= 0) return null;
  if (shippingPaise == null || !Number.isInteger(shippingPaise) || shippingPaise <= 0) return null;
  return `+ ${formatINR(shippingPaise)} shipping`;
}
