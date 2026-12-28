import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isSampleVenueId,
  SAMPLE_ID_PREFIXES,
} from "@/features/wallos/sample-venues";

describe("isSampleVenueId", () => {
  it("marks every seeded prefix as a sample", () => {
    expect(isSampleVenueId("demo_venue_thirdwave_indiranagar")).toBe(true);
    expect(isSampleVenueId("demo_bldg_kalaghoda_cafe")).toBe(true);
    expect(isSampleVenueId("show_vw_building")).toBe(true);
    expect(isSampleVenueId("seed_venue_amber")).toBe(true);
  });

  it("leaves real venues and buildings alone", () => {
    // What newId("venue") / newId("bldg") produce for a venue that signed up.
    expect(isSampleVenueId("venue_Xy3k9Qp2mN1a")).toBe(false);
    expect(isSampleVenueId("bldg_Ab12Cd34Ef56")).toBe(false);
    // The migration-0050 default venue is a real one, not seed data.
    expect(isSampleVenueId("venue_default")).toBe(false);
    expect(isSampleVenueId("building_default")).toBe(false);
  });

  it("only matches the prefix, not the word anywhere in the id", () => {
    expect(isSampleVenueId("venue_demo_hall")).toBe(false);
    expect(isSampleVenueId("DEMO_venue")).toBe(false);
  });

  it("treats a missing id as not a sample", () => {
    expect(isSampleVenueId(null)).toBe(false);
    expect(isSampleVenueId(undefined)).toBe(false);
    expect(isSampleVenueId("")).toBe(false);
  });

  it("covers the prefix the demo venue seed actually writes", () => {
    expect(SAMPLE_ID_PREFIXES).toContain("demo_");
  });
});

describe("seed-demo-venues.mjs uses made-up names only", () => {
  // __tests__ -> wallos -> features -> src -> web -> apps -> repo root
  const ROOT = resolve(__dirname, "../../../../../..");
  const seed = readFileSync(
    resolve(ROOT, "packages/db/scripts/seed-demo-venues.mjs"),
    "utf8"
  );

  /** The `org:` and `name:` strings: what ends up on a public page. */
  const shownNames = [...seed.matchAll(/^\s*(?:org|name):\s*"([^"]+)"/gm)].map(
    (m) => m[1]
  );

  it("finds the venue names it is meant to check", () => {
    // Eight venues, an org and a name each.
    expect(shownNames.length).toBe(16);
  });

  it("names no real chain or brand", () => {
    // The ones the earlier version used, plus the obvious national chains.
    const brands =
      /third wave|blue tokai|barista|cowrks|connemara|\btaj\b|fab ?caf|kala ghoda caf|starbucks|coffee day|\bccd\b|costa coffee|chaayos|tim hortons|wework|awfis|91springboard|marriott|hyatt|oberoi|\bleela\b|\bitc\b|radisson|hilton|lemon tree/i;
    const hits = shownNames.filter((n) => brands.test(n));
    expect(hits, `Real business names in the demo seed: ${hits.join(", ")}`).toEqual([]);
  });

  it("marks every organisation as a sample", () => {
    const orgs = [...seed.matchAll(/^\s*org:\s*"([^"]+)"/gm)].map((m) => m[1]);
    expect(orgs.length).toBe(8);
    for (const org of orgs) expect(org).toMatch(/\(sample\)$/);
  });
});
