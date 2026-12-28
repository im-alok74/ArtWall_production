import { describe, expect, it } from "vitest";
import { decodeFunctionData, parseAbi, toFunctionSelector } from "viem";

import {
  isTampered,
  likePattern,
  maskEmail,
  replaceNfcTagCalldata,
  replaceTagSchema,
  revokeTagSchema,
  searchTerms,
  tagSearchSchema,
  tagStateLabel,
  TAMPER_THRESHOLD,
} from "@/features/art-tags/admin-logic";

describe("NFC manager logic", () => {
  it("flags a tag only above 3 bad scans", () => {
    expect(TAMPER_THRESHOLD).toBe(3);
    expect(isTampered(3)).toBe(false);
    expect(isTampered(4)).toBe(true);
  });

  it("masks an owner's address (§A13)", () => {
    expect(maskEmail("ravi.k@example.com")).toBe("r***@example.com");
    expect(maskEmail("@x")).toBe("***");
    expect(maskEmail(null)).toBeNull();
  });

  it("reads a chip UID in any spelling from the search box, and nothing else as one", () => {
    expect(searchTerms("04:A1:B2:C3:D4:E5:F6")).toEqual({ text: "04:A1:B2:C3:D4:E5:F6", uid: "04a1b2c3d4e5f6" });
    expect(searchTerms("Monsoon study")).toEqual({ text: "Monsoon study", uid: null });
    expect(searchTerms(undefined)).toBeNull();
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });

  it("parses the search form leniently", () => {
    expect(tagSearchSchema.parse({ q: "  ", status: "", page: "abc" })).toEqual({ q: undefined, status: undefined, page: 1 });
    expect(tagSearchSchema.parse({ q: "x", status: "revoked", page: "3" })).toEqual({ q: "x", status: "revoked", page: 3 });
    expect(() => tagSearchSchema.parse({ status: "gone" })).toThrow();
  });

  it("needs a typed reason to revoke or replace, and a real 7-byte UID for the new chip", () => {
    expect(revokeTagSchema.safeParse({ tagId: "t1", reason: "" }).success).toBe(false);
    expect(revokeTagSchema.safeParse({ tagId: "t1", reason: "chip cut out" }).success).toBe(true);
    const ok = replaceTagSchema.parse({ tagId: "t1", newTagUid: "04:A1:B2:C3:D4:E5:F6", reasonCode: "lost", reason: "lost at the venue" });
    expect(ok.newTagUid).toBe("04a1b2c3d4e5f6");
    expect(replaceTagSchema.safeParse({ tagId: "t1", newTagUid: "04a1", reasonCode: "lost", reason: "lost at the venue" }).success).toBe(false);
    expect(replaceTagSchema.safeParse({ tagId: "t1", newTagUid: "04a1b2c3d4e5f6", reasonCode: "stolen", reason: "lost at the venue" }).success).toBe(false);
  });

  it("builds the Safe's replaceNfcTag calldata with the contract's reason codes", () => {
    const hash = `0x${"ab".repeat(32)}` as const;
    const data = replaceNfcTagCalldata("12345", hash, "tampered");
    expect(data.startsWith(toFunctionSelector("replaceNfcTag(uint256,bytes32,uint8)"))).toBe(true);
    const abi = parseAbi(["function replaceNfcTag(uint256 tokenId, bytes32 newHash, uint8 reason)"]);
    expect(decodeFunctionData({ abi, data }).args).toEqual([12345n, hash, 3]);
    expect(() => replaceNfcTagCalldata("1", "0x1234", "other")).toThrow();
  });

  it("labels a replaced chip as retired", () => {
    expect(tagStateLabel({ bindingStatus: "revoked", replacedByTagId: "tag_2" })).toBe("retired (replaced)");
    expect(tagStateLabel({ bindingStatus: "revoked", replacedByTagId: null })).toBe("revoked");
    expect(tagStateLabel({ bindingStatus: "bound", replacedByTagId: null })).toBe("bound");
  });
});
