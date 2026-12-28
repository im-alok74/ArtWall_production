import { describe, expect, it } from "vitest";

import { buildControlCenter, type ControlCenterFacts } from "@/features/artworks/control-center";

const base: ControlCenterFacts = {
  artworkId: "art_1",
  lifecycleStatus: "published",
  isPublic: true,
  availability: "available",
  pricePaise: 250_000,
  exhibitionStatus: "not_exhibited",
  artworkBlocked: false,
  trust: {
    identityVerified: true,
    physicalBindingVerified: false,
    blockchainAnchored: false,
    coaIssued: false,
    curationApproved: false,
  },
  coaTier: 0,
  coaLevel: 0,
  provenanceLevel: 0,
  chainRegistered: false,
  bindingLevel: 0,
  certificationPath: "lazy",
  royaltyBps: null,
};

const panel = (facts: ControlCenterFacts, key: string) => buildControlCenter(facts).find((p) => p.key === key)!;

describe("Artwork Control Center (Bible Part 2 §19)", () => {
  it("shows all seven state domains, each on its own", () => {
    expect(buildControlCenter(base).map((p) => p.key)).toEqual([
      "documentation",
      "blockchain",
      "physical",
      "marketplace",
      "secondary",
      "royalty",
      "exhibition",
    ]);
  });

  it("a verified artist with no COA can still sell first-hand (rules 4, 5)", () => {
    const market = panel(base, "marketplace");
    expect(market.ok).toBe(true);
    expect(market.blockers).toEqual([]);
    expect(panel(base, "documentation").state).toContain("No COA (a valid state)");
    expect(panel(base, "documentation").blockers).toEqual([]);
  });

  it("says why resale, royalty and exhibition are not open yet", () => {
    expect(panel(base, "secondary").blockers).toContain("Blockchain provenance has not been anchored yet.");
    expect(panel(base, "royalty").ok).toBe(false);
    const exhibition = panel(base, "exhibition");
    expect(exhibition.blockers).toEqual(
      expect.arrayContaining(["The physical work is not bound to a verified tag yet.", "Blockchain provenance has not been anchored yet."])
    );
    expect(exhibition.actions).toEqual([]);
  });

  it("offers Add to exhibition once bound and anchored", () => {
    const ready = {
      ...base,
      trust: { ...base.trust, physicalBindingVerified: true, blockchainAnchored: true },
      provenanceLevel: 3,
      bindingLevel: 2,
    };
    const exhibition = panel(ready, "exhibition");
    expect(exhibition.ok).toBe(true);
    expect(exhibition.actions.map((a) => a.label)).toEqual(["Add to exhibition"]);
    expect(panel(ready, "secondary").ok).toBe(true);
  });

  it("a work registered on chain says so, even at P0; the P-level and its gate do not move", () => {
    expect(panel(base, "blockchain").state).toBe("P0: nothing recorded · lazy mint (free, on first trigger)");
    const registered = panel({ ...base, chainRegistered: true }, "blockchain");
    expect(registered.state).toBe("P0: nothing recorded · Registered on-chain · lazy mint (free, on first trigger)");
    expect(registered.ok).toBe(false); // still P0: display only
    expect(panel({ ...base, chainRegistered: true }, "secondary").ok).toBe(false);
  });

  it("an unverified artist cannot sell, and a price on request is said plainly", () => {
    const market = panel({ ...base, trust: { ...base.trust, identityVerified: false }, pricePaise: null }, "marketplace");
    expect(market.ok).toBe(false);
    expect(market.state).toContain("price on request");
    expect(market.blockers).toEqual(expect.arrayContaining(["The artist's identity is not verified yet.", "This artwork is price on request."]));
  });

  it("an archived work has no listing action", () => {
    const market = panel({ ...base, lifecycleStatus: "archived", isPublic: false }, "marketplace");
    expect(market.state).toMatch(/^Archived/);
    expect(market.actions).toEqual([]);
  });

  it("shows an approved royalty as a percentage", () => {
    expect(panel({ ...base, royaltyBps: 750 }, "royalty").state).toMatch(/^7\.5% on resale/);
  });
});
