/**
 * Buyer-facing words for the payment hold on a marketplace sale.
 *
 * Bible §82 (with §A1): do not call application logic a legally autonomous
 * "escrow" unless the regulated payment structure supports it. The hold
 * itself (escrow_holds, the escrow_mode field, escrow.ts) keeps its internal
 * name; only what a buyer reads changes. Every buyer-facing sentence about
 * the hold lives here so a page cannot drift back to the old word.
 */
export const PAYMENT_HOLD_COPY = {
  /** Offer checkout, under the total. */
  offerCheckout: "Your payment is held until you confirm delivery.",
  /** Cart checkout, under the total. */
  cartCheckout:
    "Your payment is held and released to each artist only after you confirm delivery (or after the dispute window).",
  /** Cart summary, closing each artist's split line. */
  cartLine: "Held until you receive it.",
  /** The split preview on the artwork page. */
  splitFooter: "Held until delivery is confirmed, then released per this split.",
  /** The order.confirmed email, after "Each artist now has a chance to accept and ship their work;". */
  orderConfirmedEmail: "your payment is held until you receive it.",
} as const;
