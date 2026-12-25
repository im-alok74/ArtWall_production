import { describe, expect, it } from "vitest";

import { NOTICE_VERSION, REQUIRED_PURPOSES } from "@/features/physical-wall/consent";
import {
  ACCOUNT_CONSENT_PATH,
  consentStepPath,
  consentStepReturnPath,
  destinationAfterSignIn,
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

describe("consent step for an account with no account consent (Bible §121)", () => {
  it("an account that has consented goes straight to where it was headed", () => {
    expect(destinationAfterSignIn(true, "/discover")).toBe("/discover");
  });

  it("an account with no consent stops at the step first, keeping the destination", () => {
    expect(ACCOUNT_CONSENT_PATH).toBe("/consent");
    expect(destinationAfterSignIn(false, "/discover")).toBe("/consent?next=%2Fdiscover");
    expect(destinationAfterSignIn(false, "/art/x?tab=story")).toBe(
      `/consent?next=${encodeURIComponent("/art/x?tab=story")}`
    );
  });

  it("never loops back into the step, and drops off-site destinations", () => {
    expect(consentStepPath("/consent")).toBe("/consent");
    expect(consentStepPath("/consent?next=/discover")).toBe("/consent");
    expect(consentStepPath("//evil.example")).toBe("/consent");
    expect(consentStepPath("https://evil.example/")).toBe("/consent");
    expect(consentStepPath(null)).toBe("/consent");
  });

  it("the return path is a same-site path that is not the step", () => {
    expect(consentStepReturnPath("/discover")).toBe("/discover");
    expect(consentStepReturnPath("/consented-works")).toBe("/consented-works");
    expect(consentStepReturnPath("/consent")).toBeUndefined();
    expect(consentStepReturnPath("/consent/")).toBeUndefined();
    expect(consentStepReturnPath("/\\evil.example")).toBeUndefined();
    expect(consentStepReturnPath(undefined)).toBeUndefined();
  });
});
