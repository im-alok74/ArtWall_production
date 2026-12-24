import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AdminMfaPanel } from "@/features/admin-mfa/admin-mfa-panel";
import { ADMIN_MFA_PATH, safeAdminNext } from "@/features/admin-mfa/gate";
import { getActor, hasRole } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Verify it's you",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Bible §106: the two-factor step for admins, when ADMIN_MFA_REQUIRED is on.
 *
 * Outside the admin layout on purpose: that layout is itself behind the gate,
 * so putting this page inside it would send an unverified admin round in a
 * loop. It still checks the admin role itself, with the plain role check
 * rather than requireRolePage (which would redirect here again).
 */
export default async function AdminMfaPage({ searchParams }: PageProps<"/physical-wall/admin-mfa">) {
  const params = await searchParams;
  const next = safeAdminNext(typeof params.next === "string" ? params.next : null);
  // Bible §106 step-up: ?fresh=1 asks for a new code even on a verified session.
  const fresh = params.fresh === "1";

  const actor = await getActor();
  if (!actor) redirect(`/sign-in?callbackUrl=${encodeURIComponent(`${ADMIN_MFA_PATH}?next=${encodeURIComponent(next)}`)}`);
  if (!hasRole(actor, "admin")) redirect("/physical-wall");

  return (
    <div className="mx-auto max-w-xl px-5 pt-24 pb-24 sm:px-8">
      <h1 className="font-heading text-display">Verify it&rsquo;s you</h1>
      <p className="text-ink-muted mt-2 text-sm leading-6">
        The admin area needs two-factor sign-in. You are signed in as {actor.email}.
      </p>
      <div className="mt-8">
        <AdminMfaPanel next={next} mode="step-up" fresh={fresh} />
      </div>
    </div>
  );
}
