import { describe, expect, it } from "vitest";

import { chainName } from "@/features/blockchain/chains";
// Lives beside the seed scripts (plain node, no path alias), so the test reaches out to it.
import { anchoredLabel, seedChain } from "../../../../scripts/seed-chain.mjs";

/**
 * The demo seed wrote "Commitment anchored on Base Sepolia" into provenance
 * while the laptop demo runs on a local Anvil (31337). The label must name the
 * chain the app is configured for.
 */
describe("seedChain", () => {
  it("names the local Anvil chain the demo is configured for", () => {
    const chain = seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "31337" });
    expect(chain).toEqual({ id: 31337, name: "Local test chain (Anvil)" });
    expect(anchoredLabel(chain)).toBe("Commitment anchored on Local test chain (Anvil)");
    expect(anchoredLabel(chain)).not.toContain("Base Sepolia");
  });

  it("defaults to Base Sepolia, as the app does, when nothing is configured", () => {
    expect(seedChain({})).toEqual({ id: 84532, name: "Base Sepolia (testnet)" });
    expect(seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "  " }).id).toBe(84532);
  });

  it("names Base mainnet and an unknown chain by id", () => {
    expect(seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "8453" }).name).toBe("Base");
    expect(seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "999" }).name).toBe("chain 999");
  });

  it("refuses a value that is not a chain id", () => {
    expect(() => seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "base-sepolia" })).toThrow(/not a chain id/);
    expect(() => seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: "0" })).toThrow(/not a chain id/);
  });

  it("uses the same names as the app's chainName", () => {
    for (const id of [1, 137, 8453, 84532, 31337, 11155111, 999]) {
      expect(seedChain({ NEXT_PUBLIC_DEFAULT_CHAIN_ID: String(id) }).name).toBe(chainName(id));
    }
  });
});
