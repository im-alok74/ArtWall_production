import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { recordSignupConsent } from "@/features/onboarding/record-signup-consent";
import { signUpWithPassword } from "@/features/onboarding/auth-actions";
import {
  SIGNUP_CONSENT_ERROR_CODE,
  SIGNUP_CONSENT_PARAM,
  SIGNUP_CONSENT_VERSION,
} from "@/features/onboarding/signup-consent";

/**
 * Supabase Auth is the one thing faked here: CI's Postgres has no auth schema.
 * The fake hands back whichever user id the test puts in `supabase.userId`,
 * standing in for the profile row the handle_new_user trigger would create.
 */
const supabase = vi.hoisted(() => ({
  userId: null as string | null,
  signUp: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signUp: async (args: unknown) => {
        supabase.signUp(args);
        return { data: { user: supabase.userId ? { id: supabase.userId } : null, session: null }, error: null };
      },
    },
  }),
}));

afterAll(purgeTestData);

beforeEach(() => {
  supabase.signUp.mockClear();
  supabase.userId = null;
});

async function accountConsents(userId: string) {
  return q<{ purpose: string; granted: boolean; notice_version: string; granted_at: Date; withdrawn_at: Date | null }>(
    `select purpose, granted, notice_version, granted_at, withdrawn_at
       from pw_consents where user_id = $1 and purpose = 'account'`,
    [userId]
  );
}

describe("sign-up consent is required and recorded (Bible §120-121)", () => {
  it.each([false, undefined, "on"])("refuses to create an account when consent is %j", async (consent) => {
    const result = await signUpWithPassword("someone@example.test", "a long passphrase", "Someone", undefined, consent);

    expect(result.error?.code).toBe(SIGNUP_CONSENT_ERROR_CODE);
    expect(supabase.signUp).not.toHaveBeenCalled();
  });

  it("records who agreed, to what, against which version and when", async () => {
    const newUser = await makeUser();
    supabase.userId = newUser.id;
    const before = Date.now();

    const result = await signUpWithPassword(newUser.email, "a long passphrase", newUser.name, "/discover", true);

    expect(result.error).toBeNull();
    expect(result.needsConfirmation).toBe(true);
    expect(supabase.signUp).toHaveBeenCalledTimes(1);

    const [call] = supabase.signUp.mock.calls[0] as [{ options: { emailRedirectTo: string } }];
    const redirect = new URL(call.options.emailRedirectTo, "http://localhost");
    expect(redirect.searchParams.get(SIGNUP_CONSENT_PARAM)).toBe(SIGNUP_CONSENT_VERSION);
    expect(redirect.searchParams.get("next")).toBe("/discover");

    const rows = await accountConsents(newUser.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].granted).toBe(true);
    expect(rows[0].notice_version).toBe(SIGNUP_CONSENT_VERSION);
    expect(rows[0].withdrawn_at).toBeNull();
    expect(new Date(rows[0].granted_at).getTime()).toBeGreaterThanOrEqual(before - 60_000);
  });

  it("is idempotent: a second record (the confirmation callback) adds no duplicate", async () => {
    const newUser = await makeUser();

    expect(await recordSignupConsent(newUser.id)).toBe(true);
    expect(await recordSignupConsent(newUser.id)).toBe(false);

    expect(await accountConsents(newUser.id)).toHaveLength(1);
  });

  it("records nothing for an id with no profile row (Supabase's placeholder for an existing email)", async () => {
    const ghost = tid("user");
    supabase.userId = ghost;

    const result = await signUpWithPassword("taken@example.test", "a long passphrase", "Taken", undefined, true);

    expect(result.error).toBeNull();
    expect(await recordSignupConsent(ghost)).toBe(false);
    expect(await q(`select 1 from pw_consents where user_id = $1`, [ghost])).toHaveLength(0);
  });
});
