/**
 * Small, pure pieces of the buyer dashboard (/dashboard, Bible §8 buyer
 * routes). The page itself only calls loaders that already back /orders,
 * /collection, /wishlist and /offers; this file decides what counts as
 * "open" and how much of each list the overview shows.
 */

/** How many rows each overview section shows before "See all". */
export const DASHBOARD_PREVIEW = 4;

interface ThreadLike {
  viewerSide: "buyer" | "seller" | null;
  status: string;
  expiresAt: Date;
  payState: string;
}

/**
 * The buyer's offers that still need something: a pending offer that has not
 * expired, or an accepted one they can still pay for. Offers on the viewer's
 * own works (seller side) belong to the studio, not here.
 */
export function openBuyerOffers<T extends ThreadLike>(threads: T[], now: Date): T[] {
  return threads.filter(
    (t) => t.viewerSide === "buyer" && ((t.status === "pending" && t.expiresAt > now) || (t.status === "accepted" && t.payState === "pay"))
  );
}

/** What the buyer is waiting on for one open offer, in a few words. */
export function buyerOfferLabel(thread: ThreadLike & { viewerCanRespond: boolean }): string {
  if (thread.status === "accepted") return "Accepted, ready to pay";
  return thread.viewerCanRespond ? "Counter offer waiting for you" : "Waiting for the artist";
}

/** Orders that still need the buyer: checkout started but not paid. */
export function awaitingPayment<T extends { status: string }>(orders: T[]): T[] {
  return orders.filter((o) => o.status === "pending_payment");
}
