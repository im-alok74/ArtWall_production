import { describe, expect, it } from "vitest";

import {
  DEFAULT_PHASH_MAX_DISTANCE,
  hammingDistance,
  isNearDuplicate,
  normalisePhash,
  phashMaxDistance,
} from "@/features/artworks/duplicate-image";

describe("perceptual hash comparison (Bible §112 L1)", () => {
  it("counts differing bits", () => {
    expect(hammingDistance("0000000000000000", "0000000000000000")).toBe(0);
    expect(hammingDistance("0000000000000000", "0000000000000001")).toBe(1);
    expect(hammingDistance("0000000000000000", "000000000000000f")).toBe(4);
    expect(hammingDistance("ba19c8ab5fa05a59", "ba19c8ab5fa05a5a")).toBe(2);
    expect(hammingDistance("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(hammingDistance("ba19c8ab5fa05a59", "45e63754a05fa5a6")).toBe(64);
  });

  it("is symmetric and ignores case", () => {
    expect(hammingDistance("BA19C8AB5FA05A59", "ba19c8ab5fa05a5a")).toBe(hammingDistance("ba19c8ab5fa05a5a", "ba19c8ab5fa05a59"));
  });

  it("treats a small distance as the same image", () => {
    expect(isNearDuplicate("ba19c8ab5fa05a59", "ba19c8ab5fa05a5a")).toBe(true);
    expect(isNearDuplicate("0000000000000000", "000000000000003f", DEFAULT_PHASH_MAX_DISTANCE)).toBe(true); // 6 bits
    expect(isNearDuplicate("0000000000000000", "000000000000007f", DEFAULT_PHASH_MAX_DISTANCE)).toBe(false); // 7 bits
  });

  it("only accepts 16 hex digits", () => {
    expect(normalisePhash("BA19C8AB5FA05A59")).toBe("ba19c8ab5fa05a59");
    expect(normalisePhash(" 0xba19c8ab5fa05a59 ")).toBe("ba19c8ab5fa05a59");
    for (const bad of ["", "ba19", "ba19c8ab5fa05a59ff", "zz19c8ab5fa05a59", null, undefined, 12]) {
      expect(normalisePhash(bad)).toBeNull();
    }
    expect(() => hammingDistance("ba19", "ba19c8ab5fa05a59")).toThrow(RangeError);
  });

  it("reads the threshold from the environment, within bounds", () => {
    expect(phashMaxDistance({})).toBe(DEFAULT_PHASH_MAX_DISTANCE);
    expect(phashMaxDistance({ PHASH_DUPLICATE_MAX_DISTANCE: "10" })).toBe(10);
    expect(phashMaxDistance({ PHASH_DUPLICATE_MAX_DISTANCE: "0" })).toBe(0);
    for (const bad of ["-1", "4.5", "abc", "33"]) {
      expect(phashMaxDistance({ PHASH_DUPLICATE_MAX_DISTANCE: bad })).toBe(DEFAULT_PHASH_MAX_DISTANCE);
    }
  });
});
