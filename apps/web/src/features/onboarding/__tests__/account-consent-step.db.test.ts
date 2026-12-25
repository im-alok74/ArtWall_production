import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as authCallback } from "@/app/api/auth/callback/route";
import ConsentPage from "@/app/consent/page";
import { POST_AUTH_DESTINATION } from "@/config/site";
import { giveAccountConsent } from "@/features/onboarding/actions";
import { signInWithPassword } from "@/features/onboarding/auth-actions";
import { hasAccountConsent, recordSignupConsent } from "@/features/onboarding/record-signup-consent";
import {
  SIGNUP_CONSENT_LABEL,
  SIGNUP_CONSENT_REQUIRED_MESSAGE,
  SIGNUP_CONSENT_VERSION,
} from "@/features/onboarding/signup-consent";
import { actAs } from "@/test/db-setup";
import { makeUser, purgeTestData, q } from "@/test/fixtures";

/**
 * The account consent step (Bible §121) against a real database: a Google
 * sign-in from the sign-in page with no consent on record stops at /consent,
 * agreeing there writes one row, and an account that already agreed goes
 * straight through.
 *
 * Supabase Auth is faked (CI's Postgres has no auth schema): the code exchange
 * and the password sign-in hand back whichever id the test puts in
 * `supabase.userId`.
 */
const supabase = vi.hoisted(() => ({ userId: null as string | null }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({
        data: { user: supabase.userId ? { id: supabase.userId } : null, session: null },
        error: null,
      }),
      signInWithPassword: async () => ({
        data: { user: supabase.userId ? { id: supabase.userId } : null, session: {} },
        error: null,
      }),
    },
  }),
}));

// The page renders a client form, which asks for a router.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("notFound");
  }),
  useRouter: () => ({ replace: () => {}, refresh: () => {} }),
}));

afterAll(purgeTestData);

beforeEach(() => {
  supabase.userId = null;
  actAs(null);
});

async function accountConsents(userId: string) {
  return q<{ granted: boolean; notice_version: string; withdrawn_at: Date | null }>(
    `select granted, notice_version, withdrawn_at
       from pw_consents where user_id = $1 and purpose = 'account'`,
    [userId]
  );
}

/** Where the callback sends the browser, as a path. */
async function callbackLandsOn(query: string): Promise<string> {
  const response = await authCallback(new Request(`http://localhost/api/auth/callback?${query}`));
  const location = new URL(response.headers.get("location") ?? "", "http://localhost");
  return location.pathname + location.search;
}

const renderConsentPage = async (next?: string) =>
  renderToStaticMarkup(await ConsentPage({ searchParams: Promise.resolve(next ? { next } : {}) } as never));

describe("account consent step for sign-ins with no consent on record (Bible §121)", () => {
  it("a new Google account from the sign-in page is sent to the consent step, with nothing recorded", async () => {
    const newUser = await makeUser();
    supabase.userId = newUser.id;

    expect(await callbackLandsOn("code=abc&next=%2Fdiscover")).toBe("/consent?next=%2Fdiscover");
    expect(await accountConsents(newUser.id)).toHaveLength(0);

    // The step shows the same notice and an unticked box.
    actAs(newUser);
    const html = await renderConsentPage("/discover");
    expect(html).toContain(SIGNUP_CONSENT_LABEL);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*name="consent_account"/);
    expect(html).not.toMatch(/<input[^>]*name="consent_account"[^>]*checked/);
  });

  it("agreeing on the step records the consent once and returns to where they were going", async () => {
    const newUser = await makeUser();
    supabase.userId = newUser.id;
    actAs(newUser);

    expect(await giveAccountConsent({ consent: true, next: "/discover" })).toEqual({ ok: true, data: "/discover" });
    // A double submit adds nothing.
    expect(await giveAccountConsent({ consent: true, next: "/discover" })).toEqual({ ok: true, data: "/discover" });

    const rows = await accountConsents(newUser.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].granted).toBe(true);
    expect(rows[0].notice_version).toBe(SIGNUP_CONSENT_VERSION);
    expect(rows[0].withdrawn_at).toBeNull();

    // The next Google sign-in goes straight through.
    expect(await callbackLandsOn("code=abc&next=%2Fdiscover")).toBe("/discover");
  });

  it.each([false, undefined, "on", "true", 1])("records nothing when the box was not ticked (%j)", async (consent) => {
    const newUser = await makeUser();
    actAs(newUser);

    expect(await giveAccountConsent({ consent, next: "/discover" })).toEqual({
      ok: false,
      error: SIGNUP_CONSENT_REQUIRED_MESSAGE,
    });
    expect(await accountConsents(newUser.id)).toHaveLength(0);
  });

  it("records for the signed-in account only, and refuses a signed-out caller", async () => {
    expect((await giveAccountConsent({ consent: true })).ok).toBe(false);

    const newUser = await makeUser();
    actAs(newUser);
    // Never back into the step itself, and never off-site.
    expect(await giveAccountConsent({ consent: true, next: "/consent?next=/x" })).toEqual({
      ok: true,
      data: POST_AUTH_DESTINATION,
    });
    expect(await giveAccountConsent({ consent: true, next: "//evil.example" })).toEqual({
      ok: true,
      data: POST_AUTH_DESTINATION,
    });
    expect(await accountConsents(newUser.id)).toHaveLength(1);
  });

  it("an account that already consented passes straight through the callback and the step", async () => {
    const existing = await makeUser();
    await recordSignupConsent(existing.id);
    supabase.userId = existing.id;

    expect(await callbackLandsOn("code=abc&next=%2Fdiscover")).toBe("/discover");

    actAs(existing);
    await expect(renderConsentPage("/discover")).rejects.toThrow("redirect:/discover");
    await expect(renderConsentPage()).rejects.toThrow(`redirect:${POST_AUTH_DESTINATION}`);
    expect(await accountConsents(existing.id)).toHaveLength(1);
  });

  it("a withdrawn account consent counts as none", async () => {
    const lapsed = await makeUser();
    await recordSignupConsent(lapsed.id);
    await q(`update pw_consents set withdrawn_at = now() where user_id = $1 and purpose = 'account'`, [lapsed.id]);
    supabase.userId = lapsed.id;

    expect(await hasAccountConsent(lapsed.id)).toBe(false);
    expect(await callbackLandsOn("code=abc")).toBe(`/consent?next=${encodeURIComponent(POST_AUTH_DESTINATION)}`);
  });

  it("a sign-up from the form still records its consent in the callback and goes straight on", async () => {
    const newUser = await makeUser();
    supabase.userId = newUser.id;

    expect(await callbackLandsOn(`code=abc&next=%2Fdiscover&signup_consent=${SIGNUP_CONSENT_VERSION}`)).toBe("/discover");
    expect(await accountConsents(newUser.id)).toHaveLength(1);
  });

  it("a password sign-in reports whether the account still owes the consent step", async () => {
    const legacy = await makeUser();
    supabase.userId = legacy.id;
    expect(await signInWithPassword(legacy.email, "a long passphrase")).toEqual({ error: null, consentRequired: true });

    await recordSignupConsent(legacy.id);
    expect(await signInWithPassword(legacy.email, "a long passphrase")).toEqual({ error: null, consentRequired: false });
  });
});
