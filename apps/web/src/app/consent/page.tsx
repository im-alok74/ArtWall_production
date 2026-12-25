import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AccountConsentForm } from "@/components/auth/account-consent-form";
import { POST_AUTH_DESTINATION } from "@/config/site";
import { hasAccountConsent } from "@/features/onboarding/record-signup-consent";
import { consentStepPath, consentStepReturnPath } from "@/features/onboarding/signup-consent";
import { SIGNUP_NOTICE } from "@/features/physical-wall/consent";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "One thing before you go on",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * The account consent step (Bible §121).
 *
 * /api/auth/callback and the sign-in form send an account here when it has no
 * live `account` consent, which is what a brand-new account opened with
 * "Continue with Google" on the sign-in page looks like. Same notice and the
 * same unticked box as the sign-up form. An account that has already agreed
 * is sent straight on.
 */
export default async function ConsentPage(props: PageProps<"/consent">) {
  const { next } = await props.searchParams;
  const returnTo = consentStepReturnPath(typeof next === "string" ? next : undefined);
  const user = await requireUser(consentStepPath(returnTo));

  let consented = false;
  try {
    consented = await hasAccountConsent(user.id);
  } catch (error) {
    // Showing the box again is harmless: agreeing twice records one row.
    console.error("[consent] Could not read account consent", error);
  }
  if (consented) redirect(returnTo ?? POST_AUTH_DESTINATION);

  return (
    <div className="bg-background min-h-screen px-5 pt-14 pb-16 sm:px-8 sm:pt-22 sm:pb-20">
      <div className="mx-auto flex max-w-lg flex-col gap-6">
        <div>
          <p className="text-muted-foreground text-eyebrow">ArtWall</p>
          <h1 className="font-heading text-display mt-4 text-balance">One thing before you go on.</h1>
          <p className="text-muted-foreground mt-4 text-base leading-7">
            You&rsquo;re signed in, but we don&rsquo;t have your agreement on record to run an account
            for you. Read the note below and tick the box if you&rsquo;re happy with it.
          </p>
        </div>
        <AccountConsentForm next={returnTo} noticeSummary={SIGNUP_NOTICE} />
      </div>
    </div>
  );
}
