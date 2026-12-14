/**
 * FE-3.19 admin takeover: which paths an admin account is NOT bounced from
 * into the admin shell. This decides chrome, never access: every route listed
 * keeps its own role or password gate.
 *
 * - /admin/tiles: the password-gated virtual-wall-tiles tool (CHANGES-PLAN §5).
 * - /api/*: route handlers, never a page the admin is looking at.
 * - Admin work screens that live outside /physical-wall/admin, so the shell's
 *   own links to them work instead of bouncing back to the overview:
 *   /physical-wall/ops (install queue and the Platter counter; the overview's
 *   "waiting to be installed" alert links here), /wall-manager (a venue_admin
 *   may run any venue) and /virtual/<id> (a super_admin places art on a
 *   virtual wall). Named exactly, not by a broad prefix, so the public site
 *   stays behind the takeover.
 */
const WORK_SCREENS = ["/physical-wall/ops", "/wall-manager"];

function underPath(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function bypassesTakeover(pathname: string): boolean {
  if (pathname === "/admin/tiles" || pathname.startsWith("/api/")) return true;
  if (WORK_SCREENS.some((base) => underPath(pathname, base))) return true;
  // One virtual building, not the public /virtual index.
  return /^\/virtual\/[^/]+$/.test(pathname);
}
