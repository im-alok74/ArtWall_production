/**
 * The consent box on the sign-up form (Bible §120-121, DPDP Rules 2025).
 *
 * The Rules want consent given by a clear affirmative act, item by item, never
 * implied by pressing a button. So sign-up carries one explicit, unticked box
 * for the only purpose that is needed to open an account (`account`). The
 * optional purposes (public profile, marketing) stay on their own questions
 * after sign-up, so nothing is bundled with it.
 *
 * The version stamped on the consent row is the notice version from
 * features/physical-wall/consent.ts, the one place the notice text lives.
 *
 * Pure data and checks. Safe to import from a client component.
 */

import { NOTICE_VERSION, type ConsentPurpose } from "@/features/physical-wall/consent";
import { safeLocalPath } from "@/lib/sign-in-redirect";

/** Which purpose the sign-up box grants. */
export const SIGNUP_CONSENT_PURPOSE: ConsentPurpose = "account";

/** The notice version recorded with a sign-up consent. */
export const SIGNUP_CONSENT_VERSION = NOTICE_VERSION;

/** Error code returned when someone tries to sign up without ticking the box. */
export const SIGNUP_CONSENT_ERROR_CODE = "CONSENT_REQUIRED";

export const SIGNUP_CONSENT_LABEL =
  "I agree to ArtWall processing my name and email to create and run my account, as described above.";

export const SIGNUP_CONSENT_REQUIRED_MESSAGE =
  "Tick the box to agree to us processing your name and email. We can't open an account without it.";

/**
 * Query parameter carried through the OAuth and email-confirmation redirects,
 * so a sign-up that finishes on /api/auth/callback can record the consent the
 * person gave on the form.
 */
export const SIGNUP_CONSENT_PARAM = "signup_consent";

/**
 * Only a real `true` counts. A missing value, a string, or anything truthy
 * that is not the boolean itself is treated as no consent, because silence or
 * an accident is not an affirmative act.
 */
export function hasSignupConsent(value: unknown): value is true {
  return value === true;
}

/**
 * A callback URL carries the version the form showed. Anything else (missing,
 * empty, an old or made-up version) records nothing.
 */
export function isSignupConsentParam(value: string | null | undefined): boolean {
  return value === SIGNUP_CONSENT_VERSION;
}

/**
 * The consent step for an account that has no live `account` consent.
 *
 * "Continue with Google" on the sign-in page can open a brand-new account
 * without ever showing the sign-up box, and accounts made before the box
 * existed have no row either. Supabase creates the account before we get a
 * say, so the next best thing is to stop at this step, with the same unticked
 * box and notice, before the person reaches anything else (Bible §121).
 */
export const ACCOUNT_CONSENT_PATH = "/consent";

const CONSENT_STEP = /^\/consent(?:[/?#]|$)/;

/**
 * Where the consent step returns someone after they agree: a same-site path,
 * and never the step itself, so it cannot send anyone round in a loop.
 */
export function consentStepReturnPath(value: string | null | undefined): string | undefined {
  const path = safeLocalPath(value);
  return path && !CONSENT_STEP.test(path) ? path : undefined;
}

/** The consent step, carrying where the person was headed. */
export function consentStepPath(next: string | null | undefined): string {
  const returnTo = consentStepReturnPath(next);
  return returnTo ? `${ACCOUNT_CONSENT_PATH}?next=${encodeURIComponent(returnTo)}` : ACCOUNT_CONSENT_PATH;
}

/**
 * Where a just-signed-in account goes: straight on when it already has a live
 * `account` consent, otherwise through the consent step first.
 */
export function destinationAfterSignIn(hasAccountConsent: boolean, next: string): string {
  return hasAccountConsent ? next : consentStepPath(next);
}
