import "server-only";

import { newId } from "@/features/physical-wall/actions/shared";
import {
  SIGNUP_CONSENT_PURPOSE,
  SIGNUP_CONSENT_VERSION,
} from "@/features/onboarding/signup-consent";
import { getSql } from "@/lib/db";

/**
 * Write the sign-up consent into the Consent Manager record (`pw_consents`).
 *
 * The row says who agreed, to which purpose, against which notice version, and
 * when (`granted_at`), which is the evidence DPDP s.6(10) puts on us to keep.
 *
 * Safe to call more than once: an `account` consent that is already live is
 * left alone, so a retried callback or the later onboarding step never stacks
 * duplicates. The insert selects from "user", so an id with no profile row
 * (Supabase returns a placeholder user when an email is already registered)
 * records nothing instead of failing.
 *
 * Returns true when a new row was written.
 */
export async function recordSignupConsent(userId: string): Promise<boolean> {
  const sql = getSql();
  const rows = (await sql`
    insert into pw_consents (id, user_id, purpose, granted, notice_version)
    select ${newId("con")}, u.id, ${SIGNUP_CONSENT_PURPOSE}, true, ${SIGNUP_CONSENT_VERSION}
    from "user" u
    where u.id = ${userId}
    on conflict (user_id, purpose) where withdrawn_at is null and user_id is not null
    do nothing
    returning id
  `) as { id: string }[];
  return rows.length > 0;
}
