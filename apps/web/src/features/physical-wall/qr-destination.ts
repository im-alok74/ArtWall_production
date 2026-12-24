/**
 * Where a resolved QR sends the person who scanned it (C06, Bible §33).
 *
 * Pure so the routing rule can be tested without a request: the /q/[token]
 * page does the side effects (scan log, demand signals) and then redirects to
 * whatever this returns.
 *
 * Rule 22 / invariant 12: a slot code goes to the slot's public page and never
 * to an artwork. What hangs on the slot is looked up there at scan time, so the
 * same sticker survives every rotation and an empty slot is still a valid scan.
 */
export function qrDestination(subjectType: string, subjectId: string, token: string): string | null {
  switch (subjectType) {
    case "artwork":
      return `/physical-wall/a/${encodeURIComponent(subjectId)}`;
    case "slot":
      return `/wall/${encodeURIComponent(subjectId)}`;
    case "visitor":
    case "artist":
    case "booking":
      // A coupon. Only staff can act on it, and the counter screen enforces
      // that; a customer who scans their own code sees a sign-in prompt
      // rather than a dead end.
      return `/physical-wall/ops/perk/${encodeURIComponent(token)}`;
    default:
      return null;
  }
}
