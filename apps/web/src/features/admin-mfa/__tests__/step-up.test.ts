import { describe, expect, it } from "vitest";

import { parseTotpVerifiedAt, STEP_UP_MAX_AGE_SECONDS, stepUpGate } from "@/features/admin-mfa/step-up";

describe("parseTotpVerifiedAt (Bible §106 step-up)", () => {
  it("takes the latest totp timestamp from the amr claim", () => {
    expect(
      parseTotpVerifiedAt([
        { method: "password", timestamp: 1_800_000_900 },
        { method: "totp", timestamp: 1_800_000_100 },
        { method: "totp", timestamp: 1_800_000_500 },
      ])
    ).toBe(1_800_000_500);
  });

  it("is null when the session never entered a code", () => {
    expect(parseTotpVerifiedAt([{ method: "password", timestamp: 1_800_000_000 }])).toBeNull();
    expect(parseTotpVerifiedAt([{ method: "oauth", timestamp: 1_800_000_000 }])).toBeNull();
    expect(parseTotpVerifiedAt([])).toBeNull();
  });

  it("ignores anything malformed rather than trusting it", () => {
    for (const junk of [undefined, null, "totp", 42, {}, { method: "totp", timestamp: 1 }]) {
      expect(parseTotpVerifiedAt(junk)).toBeNull();
    }
    expect(
      parseTotpVerifiedAt([
        null,
        "totp",
        { method: "TOTP", timestamp: 1_800_000_000 },
        { method: "totp", timestamp: "1800000000" },
        { method: "totp", timestamp: Number.NaN },
        { method: "totp", timestamp: -5 },
        { method: "totp" },
      ])
    ).toBeNull();
  });
});

describe("stepUpGate (Bible §106 step-up)", () => {
  const now = 1_800_000_000;

  it("lets everything through while ADMIN_MFA_REQUIRED is off", () => {
    for (const verifiedAt of [null, undefined, now - 86_400, now]) {
      expect(stepUpGate({ required: false, verifiedAt, nowSeconds: now })).toBe("ok");
    }
  });

  it("wants a code from the last 10 minutes once it is on", () => {
    expect(STEP_UP_MAX_AGE_SECONDS).toBe(600);
    expect(stepUpGate({ required: true, verifiedAt: now, nowSeconds: now })).toBe("ok");
    expect(stepUpGate({ required: true, verifiedAt: now - 599, nowSeconds: now })).toBe("ok");
    expect(stepUpGate({ required: true, verifiedAt: now - 600, nowSeconds: now })).toBe("ok");
    expect(stepUpGate({ required: true, verifiedAt: now - 601, nowSeconds: now })).toBe("stale");
    expect(stepUpGate({ required: true, verifiedAt: now - 86_400, nowSeconds: now })).toBe("stale");
  });

  it("refuses a session with no code at all", () => {
    expect(stepUpGate({ required: true, verifiedAt: null, nowSeconds: now })).toBe("stale");
    expect(stepUpGate({ required: true, verifiedAt: undefined, nowSeconds: now })).toBe("stale");
    expect(stepUpGate({ required: true, verifiedAt: Number.NaN, nowSeconds: now })).toBe("stale");
  });

  it("allows a small clock difference but not a timestamp far in the future", () => {
    expect(stepUpGate({ required: true, verifiedAt: now + 30, nowSeconds: now })).toBe("ok");
    expect(stepUpGate({ required: true, verifiedAt: now + 60, nowSeconds: now })).toBe("ok");
    expect(stepUpGate({ required: true, verifiedAt: now + 61, nowSeconds: now })).toBe("stale");
  });

  it("takes a custom window", () => {
    expect(stepUpGate({ required: true, verifiedAt: now - 120, nowSeconds: now, maxAgeSeconds: 60 })).toBe("stale");
    expect(stepUpGate({ required: true, verifiedAt: now - 30, nowSeconds: now, maxAgeSeconds: 60 })).toBe("ok");
  });
});
