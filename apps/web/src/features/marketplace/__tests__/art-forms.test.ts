import { describe, expect, it } from "vitest";

import { artFormCopy, artFormFromSlug, artFormPath } from "@/features/marketplace/art-forms";
import { ARTWORK_CATEGORIES } from "@/features/marketplace/categories";

describe("art form landing pages (/art/[artform])", () => {
  it("resolves every marketplace category, forgiving case and stray space", () => {
    for (const c of ARTWORK_CATEGORIES) {
      expect(artFormFromSlug(c)).toBe(c);
      expect(artFormFromSlug(c.toUpperCase())).toBe(c);
    }
    expect(artFormFromSlug("%20Painting%20")).toBe("painting");
    expect(artFormFromSlug("Mixed-Media")).toBe("mixed-media");
  });

  it("returns null for anything that is not a category", () => {
    for (const slug of ["", "paintings", "mixed media", "oil", "%E0%A4%A", "../painting", "painting/x"]) {
      expect(artFormFromSlug(slug)).toBeNull();
    }
  });

  it("has a path, a title and a description for every category", () => {
    for (const c of ARTWORK_CATEGORIES) {
      expect(artFormPath(c)).toBe(`/art/${c}`);
      const copy = artFormCopy(c);
      expect(copy.title).toMatch(/for sale$/);
      expect(copy.description.length).toBeGreaterThan(40);
      expect(copy.description.length).toBeLessThanOrEqual(160);
    }
    expect(artFormCopy("mixed-media").label).toBe("Mixed media");
  });
});
