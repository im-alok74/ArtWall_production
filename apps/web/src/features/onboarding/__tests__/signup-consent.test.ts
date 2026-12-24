import { describe, expect, it } from "vitest";

import { NOTICE_VERSION, REQUIRED_PURPOSES } from "@/features/physical-wall/consent";
import {
  hasSignupConsent,
  isSignupConsentParam,
  SIGNUP_CONSENT_PURPOSE,
  SIGNUP_CONSENT_VERSION,
} from "@/features/onboarding/signup-consent";

describe("sign-up consent validation (Bible §121)", () => {
  it("accepts only an explicit true", () => {
    expect(hasSignupConsent(true)).toBe(true);
  });

  it.each([false, undefined, null, "on", "true", 1, {}, []])(
    "treats %j as no consent",
    (value) => {
      expect(hasSignupConsent(value)).toBe(false);
    }
  );

  it("grants the one purpose an account needs, and nothing bundled with it", () => {
    expect(SIGNUP_CONSENT_PURPOSE).toBe("account");
    expect(REQUIRED_PURPOSES).toEqual([SIGNUP_CONSENT_PURPOSE]);
  });

  it("stamps the current notice version", () => {
    expect(SIGNUP_CONSENT_VERSION).toBe(NOTICE_VERSION);
  });

  it("a callback records consent only for the version the form showed", () => {
    expect(isSignupConsentParam(SIGNUP_CONSENT_VERSION)).toBe(true);
    expect(isSignupConsentParam(null)).toBe(false);
    expect(isSignupConsentParam(undefined)).toBe(false);
    expect(isSignupConsentParam("")).toBe(false);
    expect(isSignupConsentParam("v0")).toBe(false);
    expect(isSignupConsentParam("1")).toBe(false);
  });
});
