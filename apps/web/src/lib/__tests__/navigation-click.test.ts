import { describe, expect, it } from "vitest";

import { type LinkClick, startsNavigation } from "@/lib/navigation-click";

const here = "https://artwall.test/discover?tag=oil";

const click = (overrides: Partial<LinkClick> = {}): LinkClick => ({
  href: "https://artwall.test/artists",
  target: "",
  download: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe("startsNavigation", () => {
  it("is true for a plain click to another page of this site", () => {
    expect(startsNavigation(click(), here)).toBe(true);
  });

  it("counts a change of query alone as a navigation", () => {
    expect(startsNavigation(click({ href: "https://artwall.test/discover?tag=ink" }), here)).toBe(true);
  });

  it("ignores a link to the page already open, or to an anchor on it", () => {
    expect(startsNavigation(click({ href: here }), here)).toBe(false);
    expect(startsNavigation(click({ href: `${here}#prints` }), here)).toBe(false);
  });

  it("ignores clicks that open a new tab or window", () => {
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) {
      expect(startsNavigation(click({ [key]: true }), here), key).toBe(false);
    }
    expect(startsNavigation(click({ button: 1 }), here)).toBe(false);
    expect(startsNavigation(click({ target: "_blank" }), here)).toBe(false);
    expect(startsNavigation(click({ target: "_self" }), here)).toBe(true);
  });

  it("ignores downloads, other sites, non-web links and anchors with no href", () => {
    expect(startsNavigation(click({ download: true }), here)).toBe(false);
    expect(startsNavigation(click({ href: "https://elsewhere.test/artists" }), here)).toBe(false);
    expect(startsNavigation(click({ href: "mailto:hello@artwall.test" }), here)).toBe(false);
    expect(startsNavigation(click({ href: "tel:+910000000000" }), here)).toBe(false);
    expect(startsNavigation(click({ href: null }), here)).toBe(false);
  });

  it("resolves a relative href against the current page", () => {
    expect(startsNavigation(click({ href: "/sign-in" }), here)).toBe(true);
  });
});
