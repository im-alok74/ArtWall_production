const STUDIO_PATH = /^\/studio(\/|$)/;

export const isStudioPath = (pathname: string) => STUDIO_PATH.test(pathname);

/**
 * Pages that always send a signed-out visitor to sign-in. Each one already
 * does this itself (requireUser, requireBuyerPage, requireRolePage and the
 * hand-written getSessionUser checks); this list only lets the proxy do it
 * first, with a real 307, before any of the page renders.
 *
 * Kept to whole segments so a public neighbour is never caught: /curator/[slug]
 * and /physical-wall/a/[id] stay open, /curator/apply does not.
 */
const SIGNED_IN_PATHS = /^\/(studio|dashboard|offers|wishlist|wallet|welcome|start|join|consent|wall-manager|venue|curator\/(apply|consignments))(\/|$)/;

/** Marketplace pages are a 404 while checkout is off, so only gate them when it is on. */
const MARKETPLACE_PATHS = /^\/(cart|checkout|collection|orders)(\/|$)/;

/** Same for the physical wall: its layout is a 404 while the venue is closed. */
const PHYSICAL_WALL_PATHS =
  /^\/physical-wall\/(account|book|bookings|waitlist|welcome|ops|admin)(\/|$)/;

export interface SignInGateFlags {
  marketplaceCheckout: boolean;
  physicalWall: boolean;
}

/** True when a signed-out visitor to `pathname` would only be sent to sign-in. */
export function requiresSignIn(pathname: string, flags: SignInGateFlags): boolean {
  if (SIGNED_IN_PATHS.test(pathname)) return true;
  if (flags.marketplaceCheckout && MARKETPLACE_PATHS.test(pathname)) return true;
  return flags.physicalWall && PHYSICAL_WALL_PATHS.test(pathname);
}

/**
 * `value` if it is a path on this site, else undefined. Resolved with the same
 * URL parser a browser uses, because prefix checks miss `/\evil.com` and
 * "/<tab>/evil.com", which both resolve to another host.
 */
export function safeLocalPath(value: string | null | undefined): string | undefined {
  if (!value?.startsWith("/")) return undefined;
  const base = "http://local.invalid";
  return new URL(value, base).origin === base ? value : undefined;
}

/** Sign-in URL that returns the visitor to where they were headed. */
export function signInRedirectPath(pathname: string, search = ""): string {
  return `/sign-in?callbackUrl=${encodeURIComponent(pathname + search)}`;
}

/**
 * The studio path to resume at after sign-in, from the `x-pathname` header the
 * proxy stamps on the request. The header is absent on prefetches (the proxy
 * skips them) and a client can send its own there, so anything that is not a
 * studio path falls back to the studio home rather than being trusted.
 */
export function studioReturnPath(header: string | null): string {
  return header && isStudioPath(header) ? header : "/studio";
}
