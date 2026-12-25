import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Admin idle timeout (Bible §106: 30-min idle timeout on admin sessions). The
 * cookie is only a timer (the last admin-area request time, signed so a client
 * cannot forge a fresh one); who the user is still comes from the verified JWT,
 * never from here.
 *
 * Two layers use it:
 * - the proxy, on every /admin and /physical-wall/admin request (always on);
 * - `requireRole("admin")` in server actions, only when
 *   ADMIN_IDLE_TIMEOUT_MINUTES is set to a positive number. A server action can
 *   be posted to any path, so the proxy's path check alone does not cover it.
 */
export const ADMIN_IDLE_MS = 30 * 60 * 1000;
export const ADMIN_ACTIVITY_COOKIE = "aw_admin_seen";

const ADMIN_PATH = /^\/(admin|physical-wall\/admin)(\/|$)/;
export const isAdminPath = (pathname: string) => ADMIN_PATH.test(pathname);

/**
 * ADMIN_IDLE_TIMEOUT_MINUTES as a whole number of minutes, or null when it is
 * unset, empty, 0 or not a positive whole number. Values above 30 are cut to
 * 30: §106 sets 30 minutes as the limit, so the setting can only tighten it.
 */
export function configuredAdminIdleMinutes(raw = process.env.ADMIN_IDLE_TIMEOUT_MINUTES): number | null {
  const text = (raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const minutes = Number(text);
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return null;
  return Math.min(minutes, ADMIN_IDLE_MS / 60_000);
}

/** The idle window in ms: the configured minutes, else the §106 default of 30. */
export function adminIdleWindowMs(raw = process.env.ADMIN_IDLE_TIMEOUT_MINUTES): number {
  const minutes = configuredAdminIdleMinutes(raw);
  return minutes === null ? ADMIN_IDLE_MS : minutes * 60_000;
}

/** Whether admin server actions also refuse a stale timer (off until the env is set). */
export function adminActionIdleCheckEnabled(raw = process.env.ADMIN_IDLE_TIMEOUT_MINUTES): boolean {
  return configuredAdminIdleMinutes(raw) !== null;
}

// Same root secret as src/lib/server-secret.ts (that module is server-only, so it cannot be imported
// by the proxy); purpose-separated so a timer value is never a valid token elsewhere.
function timerKey(): string | null {
  const secret = process.env.SERVER_SECRET ?? process.env.BETTER_AUTH_SECRET;
  return secret ? `${secret}:admin-idle:v1` : null;
}
const mac = (key: string, ts: string) => createHmac("sha256", key).update(ts).digest("hex");

/** Cookie value for "active at `now`": `<ms>.<hmac>`. Empty string when no secret is configured (always expired). */
export function signAdminTimer(now = Date.now()): string {
  const key = timerKey();
  return key ? `${now}.${mac(key, String(now))}` : "";
}

/** "ok" while the last signed activity is within the window; missing, unsigned, forged or unreadable is expired. */
export function adminIdleState(
  cookieValue: string | undefined,
  now = Date.now(),
  windowMs = adminIdleWindowMs()
): "ok" | "expired" {
  const key = timerKey();
  const [ts, sig] = (cookieValue ?? "").split(".");
  if (!key || !ts || !sig) return "expired";
  const want = Buffer.from(mac(key, ts));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "expired";
  const seen = Number(ts);
  if (!Number.isFinite(seen) || seen > now + 60_000) return "expired";
  return now - seen > windowMs ? "expired" : "ok";
}

// Lax, not Strict: with Strict the cookie is not sent when an admin opens an /admin link from
// another site (an email, a chat), and the proxy would read that as idle and sign them out.
export const adminActivityCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};
