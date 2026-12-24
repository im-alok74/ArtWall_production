/**
 * Bible §106: "step-up auth" for sensitive admin actions.
 *
 * Being signed in at aal2 is not enough for the riskiest actions (paying out
 * money, refunds, approving a royalty receiver, granting or revoking admin
 * roles): an aal2 session can be hours old, and a laptop left open is still
 * aal2. So those actions also need a code from the authenticator app entered
 * in the last few minutes.
 *
 * Supabase records every completed factor in the JWT's `amr` claim as
 * `{ method, timestamp }`, and verifying the TOTP factor again on a session
 * that is already aal2 moves its `totp` timestamp forward. So "when did this
 * admin last enter a code" comes from the verified JWT (read in
 * getSessionUser), and needs no table of our own.
 *
 * Behind the same ADMIN_MFA_REQUIRED switch as the aal2 gate: off, nothing
 * changes. Pure: no request, no database. authorize.ts applies it.
 */

/** How recent the last code must be for a sensitive action: 10 minutes. */
export const STEP_UP_MAX_AGE_SECONDS = 10 * 60;

/**
 * A timestamp this far in the future still counts, to absorb a small clock
 * difference between Supabase and this server. Anything further ahead is
 * not a real verification and is refused.
 */
const CLOCK_SKEW_SECONDS = 60;

/**
 * The time (unix seconds) of the latest TOTP verification in an `amr` claim,
 * or null if the claim holds none. Anything malformed is ignored rather than
 * trusted.
 */
export function parseTotpVerifiedAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    if (!entry || typeof entry !== "object") continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (method !== "totp") continue;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

export type StepUpVerdict = "ok" | "stale";

/** May this session run a sensitive admin action now? */
export function stepUpGate(input: {
  required: boolean;
  verifiedAt: number | null | undefined;
  nowSeconds: number;
  maxAgeSeconds?: number;
}): StepUpVerdict {
  if (!input.required) return "ok";
  const at = input.verifiedAt;
  if (typeof at !== "number" || !Number.isFinite(at)) return "stale";
  const age = input.nowSeconds - at;
  if (age < -CLOCK_SKEW_SECONDS) return "stale";
  return age <= (input.maxAgeSeconds ?? STEP_UP_MAX_AGE_SECONDS) ? "ok" : "stale";
}
