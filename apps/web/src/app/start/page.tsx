import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/session";
import { getActor } from "@/features/physical-wall/authorize";
import { getOnboardingPersona } from "@/features/onboarding/actions";
import { destinationFor } from "@/features/onboarding/destination";

export const metadata: Metadata = {
  title: "Signing you in",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Where sign-in lands when no callback was asked for (POST_AUTH_DESTINATION).
 *
 * It used to be /studio for everyone, and the studio sends anyone without a
 * finished artist profile to /studio/onboarding, so a collector who signed in
 * from the header was asked to "give your practice a public home". This page
 * decides by who is signing in instead:
 * - admin accounts go to the admin shell (the root layout's takeover would
 *   send them there too, but only after a full render of the studio);
 * - no persona yet: the one-time /welcome question;
 * - artists: their studio;
 * - buyers and curators: the same place /welcome sends them.
 */
export default async function StartPage() {
  await requireUser("/start");
  const actor = await getActor();
  if (actor?.role === "admin") redirect("/physical-wall/admin");

  const persona = await getOnboardingPersona();
  if (!persona) redirect("/welcome");
  redirect(persona === "artist" ? "/studio" : destinationFor(persona));
}
