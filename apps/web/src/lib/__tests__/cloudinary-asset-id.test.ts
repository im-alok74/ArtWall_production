import { describe, expect, it } from "vitest";

import { isUrlOfAsset, publicIdFromUrl } from "@/lib/cloudinary";

describe("isUrlOfAsset", () => {
  const url = "https://res.cloudinary.com/demo/image/upload/v1/artwall/wall/abc123.jpg";

  it("accepts the id that the URL delivers", () => {
    expect(isUrlOfAsset(url, "artwall/wall/abc123")).toBe(true);
  });

  it("rejects another asset's id, an empty id and a non-URL", () => {
    expect(isUrlOfAsset(url, "artwall/wall/clean999")).toBe(false);
    expect(isUrlOfAsset(url, "")).toBe(false);
    expect(isUrlOfAsset("nope", "artwall/wall/abc123")).toBe(false);
  });
});

describe("publicIdFromUrl", () => {
  it("reads the id from the folder onwards, skipping the version and extension", () => {
    expect(publicIdFromUrl("https://res.cloudinary.com/demo/image/upload/v1712345/artwall/artwork/abc123.jpg", "artwall/artwork")).toBe(
      "artwall/artwork/abc123"
    );
    expect(publicIdFromUrl("https://res.cloudinary.com/demo/image/upload/c_fill,w_200/artwall/artwork/x.webp", "artwall/artwork")).toBe(
      "artwall/artwork/x"
    );
  });

  it("refuses a URL outside the folder, an empty id and a non-URL", () => {
    expect(publicIdFromUrl("https://res.cloudinary.com/demo/image/upload/v1/artwall/wall/abc.jpg", "artwall/artwork")).toBeNull();
    expect(publicIdFromUrl("https://res.cloudinary.com/demo/image/upload/v1/artwall/artwork/", "artwall/artwork")).toBeNull();
    expect(publicIdFromUrl("nope", "artwall/artwork")).toBeNull();
  });
});
