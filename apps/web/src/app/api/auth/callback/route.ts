import { NextResponse } from "next/server";

import { POST_AUTH_DESTINATION } from "@/config/site";
import { hasAccountConsent, recordSignupConsent } from "@/features/onboarding/record-signup-consent";
import {
  destinationAfterSignIn,
  isSignupConsentParam,
  SIGNUP_CONSENT_PARAM,
} from "@/features/onboarding/signup-consent";
import { ADMIN_ACTIVITY_COOKIE, adminActivityCookieOptions, signAdminTimer } from "@/lib/admin-idle";
import { safeLocalPath } from "@/lib/sign-in-redirect";
import { createClient } from "@/lib/supabase/server";

/**
 * OAuth and email-confirmation landing route.
 *
 * Supabase sends the browser here with a one-time `code`, which is exchanged
 * for a session. The exchange must happen server-side in a Route Handler —
 * that is the only place able to write the auth cookie (a Server Component
 * cannot set headers; see the try/catch in src/lib/supabase/server.ts).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  // `next` arrives in a URL the user can edit: only same-site paths are honoured.
  const next = safeLocalPath(url.searchParams.get("next")) ?? POST_AUTH_DESTINATION;

  if (!code) {
    return NextResponse.redirect(new URL("/sign-in?error=missing_code", url.origin));
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    // The code is single-use and short-lived, so a stale or replayed link ends
    // up here. No detail is echoed back: the reason is for our logs, not for
    // whoever followed the link.
    console.error("[auth] Code exchange failed", error);
    return NextResponse.redirect(new URL("/sign-in?error=auth_failed", url.origin));
  }

  // Sign-up from the form (Google, or an email confirmation link) carries the
  // consent the person ticked there (Bible §121). Recorded for the account the
  // code just signed in, never for an id taken from the URL. Idempotent, so a
  // consent already written at sign-up is left as it was.
  const userId = data?.user?.id;
  if (userId && isSignupConsentParam(url.searchParams.get(SIGNUP_CONSENT_PARAM))) {
    try {
      await recordSignupConsent(userId);
    } catch (consentError) {
      console.error("[auth] Could not record sign-up consent", consentError);
    }
  }

  // No account goes on without a live `account` consent (Bible §121). Someone
  // who pressed "Continue with Google" on the sign-in page, with no account
  // yet, never saw the box, so they stop at the consent step first. Nothing is
  // recorded for them here. If the read fails we still send them to the step,
  // which checks again and lets a consented account straight through.
  let destination = next;
  if (userId) {
    let consented = false;
    try {
      consented = await hasAccountConsent(userId);
    } catch (readError) {
      console.error("[auth] Could not read account consent", readError);
    }
    destination = destinationAfterSignIn(consented, next);
  }

  const response = NextResponse.redirect(new URL(destination, url.origin));
  response.cookies.set(ADMIN_ACTIVITY_COOKIE, signAdminTimer(), adminActivityCookieOptions);
  return response;
}
