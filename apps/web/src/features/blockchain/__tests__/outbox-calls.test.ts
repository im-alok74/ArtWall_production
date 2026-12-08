import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { isAlreadyApplied, prepareCall, revertName } from "@/features/blockchain/outbox-calls";

const A = {
  artworkRegistry: "0x00000000000000000000000000000000000000a1" as const,
  revenueDistributor: "0x00000000000000000000000000000000000000b2" as const,
};
const H = `0x${"ab".repeat(32)}`;
const ADDR = "0x00000000000000000000000000000000000000c3";

describe("prepareCall", () => {
  it("maps a settlement payload to recordSettlement on the distributor", () => {
    const c = prepareCall(
      "settlement",
      {
        saleId: H, artworkTokenId: "7", amountMinor: "1200000", saleType: "secondary", wallSlotId: 5,
        bps: { platformBps: 2000, artistBps: 7000, wallOwnerBps: 1000, curatorBps: 0, originalArtistBps: 0 },
      },
      A,
    );
    expect(c.address).toBe(A.revenueDistributor);
    expect(c.functionName).toBe("recordSettlement");
    expect(c.args.slice(0, 5)).toEqual([H, 7n, 1200000n, 1, 5n]);
    expect(c.alreadyAppliedErrors).toEqual(["SaleAlreadyDistributed"]);
  });

  it("defaults wallSlotId to 0 and primary to saleType 0", () => {
    const c = prepareCall(
      "settlement",
      { saleId: H, artworkTokenId: 1, amountMinor: 1, saleType: "primary", bps: { platformBps: 10000, artistBps: 0, wallOwnerBps: 0, curatorBps: 0, originalArtistBps: 0 } },
      A,
    );
    expect(c.args[3]).toBe(0);
    expect(c.args[4]).toBe(0n);
  });

  it("maps artwork_register to registerArtwork on the registry", () => {
    const c = prepareCall(
      "artwork_register",
      { tokenId: "1", owner: ADDR, metadataHash: H, royaltyReceiver: ADDR, royaltyBps: 400 },
      A,
    );
    expect(c.address).toBe(A.artworkRegistry);
    expect(c.functionName).toBe("registerArtwork");
    expect(c.args[3]).toBe(`0x${"0".repeat(64)}`);
    expect(c.args[5]).toBe(400n);
    expect(c.alreadyAppliedErrors).toEqual(["ArtworkAlreadyExists"]);
  });

  it("rejects a bad payload (unrecoverable: the worker dead-letters it)", () => {
    expect(() => prepareCall("settlement", { saleId: "nope" }, A)).toThrow(ZodError);
    expect(() => prepareCall("artwork_register", { tokenId: 1, owner: ADDR, metadataHash: H, royaltyReceiver: ADDR, royaltyBps: 1001 }, A)).toThrow(ZodError);
  });

  it("rejects an unknown kind", () => {
    expect(() => prepareCall("mint-nft", {}, A)).toThrow("unknown outbox kind");
  });
});

describe("already-applied detection", () => {
  const wrapped = (name: string) => ({ name: "ContractFunctionExecutionError", cause: { name: "ContractFunctionRevertedError", data: { errorName: name } } });

  it("finds a custom-error name through viem's cause chain", () => {
    expect(revertName(wrapped("SaleAlreadyDistributed"))).toBe("SaleAlreadyDistributed");
  });
  it("only the expected error counts as already applied", () => {
    expect(isAlreadyApplied(wrapped("SaleAlreadyDistributed"), ["SaleAlreadyDistributed"])).toBe(true);
    expect(isAlreadyApplied(wrapped("RoyaltyBelowMinimum"), ["SaleAlreadyDistributed"])).toBe(false);
    expect(isAlreadyApplied(new Error("rpc down"), ["SaleAlreadyDistributed"])).toBe(false);
    expect(isAlreadyApplied(null, ["x"])).toBe(false);
  });
});
