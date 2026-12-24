import { describe, expect, it } from "vitest";

import { canonicalCitySlug, cityName, cityPath, citySlugOf, citySlugVariants } from "@/lib/city-slug";

describe("city slugs for /artists/[city]", () => {
  it("takes the city from a free-text location", () => {
    expect(citySlugOf("Jaipur, Rajasthan")).toBe("jaipur");
    expect(citySlugOf("  jaipur ")).toBe("jaipur");
    expect(citySlugOf("New Delhi, India")).toBe("new-delhi");
    expect(citySlugOf("Navi  Mumbai / Thane")).toBe("navi-mumbai-thane");
    expect(citySlugOf("")).toBe("");
    expect(citySlugOf(null)).toBe("");
    expect(citySlugOf(", India")).toBe("");
  });

  it("normalises a URL segment and folds old city names into the current one", () => {
    expect(canonicalCitySlug("Jaipur")).toBe("jaipur");
    expect(canonicalCitySlug("new%20delhi")).toBe("delhi");
    expect(canonicalCitySlug("Bangalore")).toBe("bengaluru");
    expect(canonicalCitySlug("bengaluru")).toBe("bengaluru");
    expect(canonicalCitySlug("bombay")).toBe("mumbai");
  });

  it("refuses segments with no city in them", () => {
    expect(canonicalCitySlug("")).toBeNull();
    expect(canonicalCitySlug("---")).toBeNull();
    expect(canonicalCitySlug("%E0%A4%A")).toBeNull();
    expect(canonicalCitySlug("a".repeat(81))).toBeNull();
  });

  it("lists the stored slugs that belong on a page", () => {
    expect(citySlugVariants("bengaluru").sort()).toEqual(["bangalore", "bengaluru"]);
    expect(citySlugVariants("varanasi").sort()).toEqual(["banaras", "benares", "varanasi"]);
    expect(citySlugVariants("jaipur")).toEqual(["jaipur"]);
  });

  it("names and paths the page from the canonical slug", () => {
    expect(cityName("delhi")).toBe("Delhi");
    expect(cityName("navi-mumbai")).toBe("Navi Mumbai");
    expect(cityPath("jaipur")).toBe("/artists/jaipur");
  });
});
