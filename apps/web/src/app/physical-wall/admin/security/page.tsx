import type { Metadata } from "next";

import { AdminMfaPanel } from "@/features/admin-mfa/admin-mfa-panel";
import { adminMfaRequired } from "@/features/admin-mfa/gate";
import { requireRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Two-factor sign-in",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Bible §106: every admin sets up an authenticator here, ideally before the
 * owner turns ADMIN_MFA_REQUIRED on (see docs/runbooks/supabase-auth-and-rls.md).
 */
export default async function AdminSecurityPage() {
  await requireRolePage("admin", "/physical-wall/admin/security");
  const required = adminMfaRequired();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-display">Security</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm leading-6">
          {required
            ? "Two-factor sign-in is required for the admin area."
            : "Two-factor sign-in is not required yet. Set it up now so you are not locked out when it is switched on."}
        </p>
      </div>
      <AdminMfaPanel next="/physical-wall/admin/security" mode="manage" />
    </div>
  );
}
