import { describe, expect, it } from "vitest";

import { reportTagKeyStartup, tagKeyProblems, tagKeysRequired } from "@/features/art-tags/startup-check";

const PROD = { NODE_ENV: "production" } as const;
const GOOD = { NTAG424_MASTER_KEY_KMS_REF: "ab".repeat(16), QR_SIGNING_ED25519_SEED: "cd".repeat(32) };

describe("tagKeysRequired", () => {
  it("only on a production server, never during next build, dev or tests", () => {
    expect(tagKeysRequired(PROD)).toBe(true);
    expect(tagKeysRequired({ ...PROD, NEXT_PHASE: "phase-production-build" })).toBe(false);
    expect(tagKeysRequired({ NODE_ENV: "development" })).toBe(false);
    expect(tagKeysRequired({ NODE_ENV: "test" })).toBe(false);
    expect(tagKeysRequired({})).toBe(false);
  });
});

describe("tagKeyProblems", () => {
  it("asks nothing where the keys are left unset on purpose (CI build, dev, tests)", () => {
    expect(tagKeyProblems({})).toEqual([]);
    expect(tagKeyProblems({ NODE_ENV: "test" })).toEqual([]);
    expect(tagKeyProblems({ ...PROD, NEXT_PHASE: "phase-production-build" })).toEqual([]);
  });

  it("names each missing key on a production server", () => {
    expect(tagKeyProblems(PROD)).toEqual([
      expect.stringMatching(/^NTAG424_MASTER_KEY_KMS_REF is not set: NFC tag scans/),
      expect.stringMatching(/^QR_SIGNING_ED25519_SEED is not set: QR ArtTags/),
    ]);
    expect(tagKeyProblems({ ...PROD, ...GOOD })).toEqual([]);
    expect(tagKeyProblems({ ...PROD, ...GOOD, QR_SIGNING_ED25519_SEED: "" })).toEqual([
      expect.stringMatching(/^QR_SIGNING_ED25519_SEED is not set/),
    ]);
  });

  it("catches a value of the wrong size, which kms.ts and qr-signing.ts would refuse at scan time", () => {
    const problems = tagKeyProblems({ ...PROD, NTAG424_MASTER_KEY_KMS_REF: "ab".repeat(8), QR_SIGNING_ED25519_SEED: "zz".repeat(32) });
    expect(problems).toEqual([
      expect.stringMatching(/^NTAG424_MASTER_KEY_KMS_REF must be 16 bytes of hex/),
      expect.stringMatching(/^QR_SIGNING_ED25519_SEED must be 32 bytes of hex/),
    ]);
  });

  it("never echoes a key", () => {
    const value = "ab".repeat(8);
    for (const problem of tagKeyProblems({ ...PROD, NTAG424_MASTER_KEY_KMS_REF: value })) {
      expect(problem).not.toContain(value);
    }
  });
});

describe("reportTagKeyStartup", () => {
  it("alerts once with every problem and never throws, so the site keeps running", async () => {
    const alerts: string[] = [];
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await reportTagKeyStartup(PROD, async (key) => void alerts.push(key))).toHaveLength(2);
      expect(alerts).toEqual([expect.stringMatching(/^art-tag-keys\.startup:NTAG424_MASTER_KEY_KMS_REF is not set/)]);
      await expect(
        reportTagKeyStartup(PROD, async () => {
          throw new Error("db down");
        }),
      ).resolves.toHaveLength(2);
      expect(await reportTagKeyStartup({ ...PROD, ...GOOD }, async (key) => void alerts.push(key))).toEqual([]);
      expect(await reportTagKeyStartup({}, async (key) => void alerts.push(key))).toEqual([]);
      expect(alerts).toHaveLength(1);
    } finally {
      console.error = quiet;
    }
  });
});
