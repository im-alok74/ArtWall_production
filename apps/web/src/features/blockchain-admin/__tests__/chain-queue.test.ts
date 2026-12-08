import { describe, expect, it } from "vitest";

import { attention, chainWiring } from "../chain-queue";

const now = new Date("2026-12-09T12:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);

describe("attention", () => {
  it("flags dead, retrying and stuck rows; leaves healthy ones alone", () => {
    expect(attention({ status: "dead", attempts: 8, submittedAt: null }, now)).toBe("dead");
    expect(attention({ status: "pending", attempts: 2, submittedAt: null }, now)).toBe("retrying");
    expect(attention({ status: "pending", attempts: 0, submittedAt: null }, now)).toBeNull(); // just queued
    expect(attention({ status: "submitted", attempts: 0, submittedAt: ago(16) }, now)).toBe("stuck");
    expect(attention({ status: "submitted", attempts: 0, submittedAt: ago(5) }, now)).toBeNull();
    expect(attention({ status: "confirmed", attempts: 1, submittedAt: ago(60) }, now)).toBeNull();
  });
});

describe("chainWiring", () => {
  it("reports presence only and prefers KMS over a raw key", () => {
    const w = chainWiring({ ARTWORK_REGISTRY_ADDRESS: "0xa", REVENUE_DISTRIBUTOR_ADDRESS: "0xb", CHAIN_OPERATOR_KMS_KEY_ID: "k", CHAIN_OPERATOR_PRIVATE_KEY: "0xsecret", CHAIN_INDEX_START_BLOCK: "10", CHAIN_OUTBOX_ENABLED: "true" });
    expect(w).toEqual({ outboxFlag: true, contractsConfigured: true, signer: "kms", indexerConfigured: true });
    expect(JSON.stringify(w)).not.toContain("secret");
  });
  it("is all-off with an empty environment, and a raw key alone is reported as such", () => {
    expect(chainWiring({})).toEqual({ outboxFlag: false, contractsConfigured: false, signer: "none", indexerConfigured: false });
    expect(chainWiring({ CHAIN_OPERATOR_PRIVATE_KEY: "0x1" }).signer).toBe("raw key");
  });
  it("needs a valid start block for the indexer", () => {
    const base = { ARTWORK_REGISTRY_ADDRESS: "0xa", REVENUE_DISTRIBUTOR_ADDRESS: "0xb" };
    expect(chainWiring({ ...base, CHAIN_INDEX_START_BLOCK: "" }).indexerConfigured).toBe(false);
    expect(chainWiring({ ...base, CHAIN_INDEX_START_BLOCK: "abc" }).indexerConfigured).toBe(false);
    expect(chainWiring({ ...base, CHAIN_INDEX_START_BLOCK: "0" }).indexerConfigured).toBe(true);
  });
});
