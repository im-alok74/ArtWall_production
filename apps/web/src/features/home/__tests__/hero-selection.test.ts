import { describe, expect, it } from "vitest";

import {
  hasUsableImage,
  heroIneligibility,
  isSampleAccountEmail,
  selectHeroWorks,
  type HeroCandidate,
} from "@/features/home/hero-selection";

/** A work that passes every part of the rule; each test breaks one thing. */
function work(id: string, over: Partial<HeroCandidate> = {}): HeroCandidate {
  return {
    id,
    imageUrl: `https://res.cloudinary.com/artwall/image/upload/${id}.jpg`,
    createdAt: "2026-12-01T00:00:00Z",
    featuredAt: null,
    isPublic: true,
    lifecycleStatus: "published",
    status: "available",
    blocked: false,
    artistPublished: true,
    artistIdentityVerified: true,
    artistVerificationStatus: "approved",
    artistEndorsementStatus: "unverified",
    artistEmail: `${id}@studio.in`,
    ...over,
  };
}

const ids = (works: HeroCandidate[]) => works.map((w) => w.id);

describe("sample accounts", () => {
  it("are addresses on reserved test and documentation domains", () => {
    for (const email of ["artist.a0@artwall.test", "x@example.test", "a@example.com", "a@EXAMPLE.org", "a@mail.example.net", "a@foo.invalid", "a@box.localhost", "a@test"]) {
      expect(isSampleAccountEmail(email), email).toBe(true);
    }
  });

  it("are not real domains that merely contain the word", () => {
    for (const email of ["a@gmail.com", "a@studio.in", "a@testing.com", "a@contest.in", "a@mytest", "test@artist.in", "a@examples.com"]) {
      expect(isSampleAccountEmail(email), email).toBe(false);
    }
  });
});

describe("usable images", () => {
  it("must be an https address on a real host", () => {
    expect(hasUsableImage("https://res.cloudinary.com/artwall/image/upload/a.jpg")).toBe(true);
    for (const url of [null, undefined, "", "   ", "/images/a.jpg", "not a url", "http://res.cloudinary.com/a.jpg", "https://localhost/a.jpg", "https://img.test/x.jpg", "https://example.com/old.jpg", "data:image/png;base64,AAAA"]) {
      expect(hasUsableImage(url), String(url)).toBe(false);
    }
  });
});

describe("the hero rule", () => {
  it("accepts a published, available work with an image by a verified artist", () => {
    expect(heroIneligibility(work("ok"))).toBeNull();
    // Either identity route counts (Bible §4 A1), as in deriveArtistLevel.
    expect(heroIneligibility(work("legacy", { artistIdentityVerified: true, artistVerificationStatus: "unverified" }))).toBeNull();
    expect(heroIneligibility(work("graded", { artistIdentityVerified: false, artistVerificationStatus: "approved" }))).toBeNull();
  });

  const refusals: [string, Partial<HeroCandidate>, RegExp][] = [
    ["a draft", { lifecycleStatus: "draft" }, /draft or private/],
    ["an archived work", { lifecycleStatus: "archived" }, /draft or private/],
    ["a private work", { isPublic: false }, /draft or private/],
    ["a sold work", { status: "sold" }, /not an available listing/],
    ["a blocked work", { blocked: true }, /blocked/],
    ["a work with no image", { imageUrl: null }, /no usable image/],
    ["a work with a placeholder image", { imageUrl: "https://img.test/x.jpg" }, /no usable image/],
    ["a sample artist's work", { artistEmail: "artist.a4@artwall.test" }, /sample or test account/],
    ["an unverified artist's work", { artistIdentityVerified: false, artistVerificationStatus: "pending" }, /not verified/],
    ["an artist with an unpublished profile", { artistPublished: false }, /not verified/],
  ];
  it.each(refusals)("refuses %s", (_label, over, reason) => {
    expect(heroIneligibility(work("w", over))).toMatch(reason);
  });

  it("endorsements alone do not verify an artist with no identity check", () => {
    expect(heroIneligibility(work("w", { artistIdentityVerified: false, artistVerificationStatus: "unverified", artistEndorsementStatus: "curator_verified" }))).toMatch(/not verified/);
  });
});

describe("selecting the hero works", () => {
  it("shows featured works only, most recent pick first, even when newer works exist", () => {
    const picked = selectHeroWorks(
      [
        work("newest", { createdAt: "2026-12-27T00:00:00Z" }),
        work("pickedFirst", { featuredAt: "2026-12-10T00:00:00Z" }),
        work("pickedLast", { featuredAt: "2026-12-20T00:00:00Z" }),
      ],
      4
    );
    expect(picked.source).toBe("featured");
    expect(ids(picked.works)).toEqual(["pickedLast", "pickedFirst"]);
  });

  it("a featured work still has to pass the rule", () => {
    const picked = selectHeroWorks(
      [
        work("blockedPick", { featuredAt: "2026-12-20T00:00:00Z", blocked: true }),
        work("goodPick", { featuredAt: "2026-12-10T00:00:00Z" }),
      ],
      4
    );
    expect(ids(picked.works)).toEqual(["goodPick"]);
  });

  it("falls back to the safe set, newest first, when no pick is showable", () => {
    const picked = selectHeroWorks(
      [
        // The live-site case: the newest uploads are test items.
        work("ironman test", { createdAt: "2026-12-28T00:00:00Z", artistIdentityVerified: false, artistVerificationStatus: "unverified" }),
        work("Bob the builder", { createdAt: "2026-12-27T00:00:00Z", artistEmail: "bob@example.com" }),
        work("hiddenPick", { featuredAt: "2026-12-20T00:00:00Z", isPublic: false }),
        work("older", { createdAt: "2026-11-01T00:00:00Z" }),
        work("newer", { createdAt: "2026-12-01T00:00:00Z" }),
      ],
      4
    );
    expect(picked.source).toBe("fallback");
    expect(ids(picked.works)).toEqual(["newer", "older"]);
  });

  it("never repeats a picture and stops at the limit", () => {
    const same = "https://res.cloudinary.com/artwall/image/upload/same.jpg";
    const picked = selectHeroWorks(
      [
        work("a", { createdAt: "2026-12-05T00:00:00Z", imageUrl: same }),
        work("b", { createdAt: "2026-12-04T00:00:00Z", imageUrl: ` ${same} ` }),
        work("c", { createdAt: "2026-12-03T00:00:00Z" }),
        work("d", { createdAt: "2026-12-02T00:00:00Z" }),
      ],
      2
    );
    expect(ids(picked.works)).toEqual(["a", "c"]);
  });

  it("returns nothing, not raw listings, when no work passes", () => {
    expect(selectHeroWorks([work("x", { lifecycleStatus: "draft" }), work("y", { imageUrl: "" })], 4)).toEqual({ source: "none", works: [] });
    expect(selectHeroWorks([], 4)).toEqual({ source: "none", works: [] });
  });

  it("orders ties by id so the slides are stable between renders", () => {
    const at = "2026-12-01T00:00:00Z";
    expect(ids(selectHeroWorks([work("b", { createdAt: at }), work("a", { createdAt: at })], 4).works)).toEqual(["a", "b"]);
    expect(ids(selectHeroWorks([work("b", { featuredAt: at }), work("a", { featuredAt: at })], 4).works)).toEqual(["a", "b"]);
  });
});
