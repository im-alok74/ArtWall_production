/**
 * Bible §106: "2FA mandatory" for admins.
 *
 * Supabase Auth MFA (TOTP) raises a session's Authenticator Assurance Level
 * from `aal1` (password, magic link or OAuth) to `aal2` (plus a code from an
 * authenticator app). The level is a claim in the verified JWT, read in
 * `getSessionUser`, so it cannot be forged by editing a cookie.
 *
 * The gate is off until the owner turns it on with ADMIN_MFA_REQUIRED=true:
 * switching it on before every admin has enrolled a factor would lock them
 * out of the admin area. Admins can enrol at any time from the admin shell
 * (/physical-wall/admin/security) while it is off. See
 * docs/runbooks/supabase-auth-and-rls.md.
 *
 * Pure: no request, no database. authorize.ts applies it.
 */

export type AssuranceLevel = "aal1" | "aal2";

/** Where an admin without aal2 is sent to enrol or enter a code. */
export const ADMIN_MFA_PATH = "/physical-wall/admin-mfa";

/** Read at call time, so a test (or a redeploy) can change it without a restart of this module. */
export function adminMfaRequired(env: Record<string, string | undefined> = process.env): boolean {
  return env.ADMIN_MFA_REQUIRED === "true";
}

export type AdminMfaVerdict = "ok" | "step_up";

/** May this admin session use the admin area? Only when MFA is not required, or the session is aal2. */
export function adminMfaGate(input: { required: boolean; aal: AssuranceLevel | null | undefined }): AdminMfaVerdict {
  if (!input.required) return "ok";
  return input.aal === "aal2" ? "ok" : "step_up";
}

/** The claim as the JWT carries it, narrowed; anything else is treated as the lowest level. */
export function parseAal(claim: unknown): AssuranceLevel | null {
  return claim === "aal1" || claim === "aal2" ? claim : null;
}

/**
 * Where to send the admin after verifying. Only a path inside the admin area:
 * `next` arrives in the query string, and an open redirect on a sign-in step
 * is exactly where a phishing link would want one.
 */
export function safeAdminNext(next: string | null | undefined): string {
  const fallback = "/physical-wall/admin";
  if (!next || !next.startsWith("/physical-wall/admin")) return fallback;
  if (next.startsWith("//") || next.includes("\\") || /[\r\n]/.test(next)) return fallback;
  if (next === ADMIN_MFA_PATH || next.startsWith(`${ADMIN_MFA_PATH}?`) || next.startsWith(`${ADMIN_MFA_PATH}/`)) return fallback;
  return next;
}
