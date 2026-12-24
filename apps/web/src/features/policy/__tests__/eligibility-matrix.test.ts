import { describe, expect, it } from "vitest";

import {
  canActivateExhibition,
  canBind,
  canCreateOffer,
  canExhibit,
  canPrimarySell,
  canReceiveRoyalty,
  canSecondarySell,
  canTransferOwnership,
  type ActivationFacts,
  type TrustDimensions,
} from "../engine";

/**
 * Bible §2, the Master Eligibility Matrix, one test per row. Columns:
 * Primary, Exhibition, Secondary. A row's artist level maps to
 * identityVerified (A0 unverified = false, A1+ = true); COA to coaIssued;
 * "Approved" blockchain to blockchainAnchored; QR/NFC/ArtFrame to
 * physicalBindingVerified.
 */
function trust(t: Partial<TrustDimensions>): TrustDimensions {
  return {
    identityVerified: false,
    physicalBindingVerified: false,
    blockchainAnchored: false,
    coaIssued: false,
    curationApproved: false,
    ...t,
  };
}

const ROWS: { row: string; t: TrustDimensions; primary: boolean; exhibition: boolean; secondary: boolean }[] = [
  { row: "Unverified, no COA", t: trust({}), primary: false, exhibition: false, secondary: false },
  { row: "Identity verified, no COA", t: trust({ identityVerified: true }), primary: true, exhibition: false, secondary: false },
  { row: "Portfolio verified, no COA", t: trust({ identityVerified: true }), primary: true, exhibition: false, secondary: false },
  { row: "Curator verified, no COA", t: trust({ identityVerified: true, curationApproved: true }), primary: true, exhibition: false, secondary: false },
  { row: "Eligible, holographic", t: trust({ identityVerified: true, coaIssued: true }), primary: true, exhibition: false, secondary: false },
  { row: "Eligible, holographic, approved", t: trust({ identityVerified: true, coaIssued: true, blockchainAnchored: true }), primary: true, exhibition: false, secondary: true },
  { row: "Eligible, any COA, approved, QR bound", t: trust({ identityVerified: true, blockchainAnchored: true, physicalBindingVerified: true }), primary: true, exhibition: true, secondary: true },
  { row: "Eligible, any COA, approved, NFC bound", t: trust({ identityVerified: true, coaIssued: true, blockchainAnchored: true, physicalBindingVerified: true, bindingLevel: "B3" }), primary: true, exhibition: true, secondary: true },
  { row: "Eligible, any COA, approved, ArtFrame", t: trust({ identityVerified: true, coaIssued: true, blockchainAnchored: true, physicalBindingVerified: true, provenanceLevel: "P4", bindingLevel: "B2" }), primary: true, exhibition: true, secondary: true },
];

describe("Master Eligibility Matrix (Bible §2)", () => {
  for (const r of ROWS) {
    it(r.row, () => {
      const primary = canPrimarySell({ trust: r.t, isPublished: true, artworkBlocked: false, availability: "available", hasPrice: true });
      const exhibition = canExhibit({ trust: r.t, artworkBlocked: false });
      const secondary = canSecondarySell({ trust: r.t, isPublished: true, artworkBlocked: false });
      expect({ primary: primary.allow, exhibition: exhibition.allow, secondary: secondary.allow }).toEqual({
        primary: r.primary,
        exhibition: r.exhibition,
        secondary: r.secondary,
      });
    });
  }

  it("a blocked work is refused in every column", () => {
    const t = ROWS[ROWS.length - 1].t;
    expect(canPrimarySell({ trust: t, isPublished: true, artworkBlocked: true, availability: "available", hasPrice: true }).reasons).toContain("ARTWORK_BLOCKED");
    expect(canExhibit({ trust: t, artworkBlocked: true }).allow).toBe(false);
    expect(canSecondarySell({ trust: t, isPublished: true, artworkBlocked: true }).allow).toBe(false);
  });
});

describe("canPrimarySell", () => {
  const t = trust({ identityVerified: true });
  it("refuses a sold or reserved work and a price on request", () => {
    expect(canPrimarySell({ trust: t, isPublished: true, artworkBlocked: false, availability: "sold", hasPrice: true }).reasons).toEqual(["NOT_AVAILABLE"]);
    expect(canPrimarySell({ trust: t, isPublished: true, artworkBlocked: false, availability: "reserved", hasPrice: true }).reasons).toEqual(["NOT_AVAILABLE"]);
    expect(canPrimarySell({ trust: t, isPublished: true, artworkBlocked: false, availability: "available", hasPrice: false }).reasons).toEqual(["NO_PRICE"]);
  });
  it("needs no exhibition, COA or blockchain (rules 5, 25, 26)", () => {
    expect(canPrimarySell({ trust: t, isPublished: true, artworkBlocked: false, availability: "available", hasPrice: true }).allow).toBe(true);
  });
});

describe("canBind", () => {
  it("lets the owner bind with no blockchain and no exhibition (rules 2, 12, 13)", () => {
    expect(canBind({ artworkBlocked: false, actorIsOwner: true }).allow).toBe(true);
  });
  it("refuses someone else and a blocked work", () => {
    expect(canBind({ artworkBlocked: false, actorIsOwner: false }).reasons).toEqual(["NOT_OWNER"]);
    expect(canBind({ artworkBlocked: true, actorIsOwner: true }).reasons).toEqual(["ARTWORK_BLOCKED"]);
  });
});

describe("canReceiveRoyalty (rule 28)", () => {
  it("needs approved blockchain provenance, not a COA", () => {
    expect(canReceiveRoyalty({ trust: trust({ identityVerified: true, coaIssued: true }), artworkBlocked: false }).reasons).toEqual(["BLOCKCHAIN_NOT_ANCHORED"]);
    expect(canReceiveRoyalty({ trust: trust({ identityVerified: true, blockchainAnchored: true }), artworkBlocked: false }).allow).toBe(true);
  });
  it("uses the granular level when given: a pending commitment (P2) is not enough", () => {
    expect(canReceiveRoyalty({ trust: trust({ identityVerified: true, blockchainAnchored: true, provenanceLevel: "P2" }), artworkBlocked: false }).allow).toBe(false);
  });
});

describe("canTransferOwnership (rule 30)", () => {
  it("only the owner, and not while an order holds the work", () => {
    expect(canTransferOwnership({ artworkBlocked: false, actorIsOwner: true, hasOpenOrder: false }).allow).toBe(true);
    expect(canTransferOwnership({ artworkBlocked: false, actorIsOwner: false, hasOpenOrder: false }).reasons).toEqual(["NOT_OWNER"]);
    expect(canTransferOwnership({ artworkBlocked: false, actorIsOwner: true, hasOpenOrder: true }).reasons).toEqual(["OPEN_ORDER"]);
  });
});

describe("canCreateOffer (§17)", () => {
  it("takes offers on a published, available work from someone else", () => {
    expect(canCreateOffer({ artworkBlocked: false, isPublished: true, availability: "available", offerorIsOwner: false }).allow).toBe(true);
  });
  it("refuses the owner, a sold work and an unpublished one", () => {
    expect(canCreateOffer({ artworkBlocked: false, isPublished: true, availability: "available", offerorIsOwner: true }).reasons).toEqual(["OWN_ARTWORK"]);
    expect(canCreateOffer({ artworkBlocked: false, isPublished: true, availability: "sold", offerorIsOwner: false }).reasons).toEqual(["NOT_AVAILABLE"]);
    expect(canCreateOffer({ artworkBlocked: false, isPublished: false, availability: "available", offerorIsOwner: false }).reasons).toEqual(["ARTWORK_NOT_PUBLISHED"]);
  });
});

describe("canActivateExhibition (§29, §86, rule 24)", () => {
  const ok: ActivationFacts = {
    exhibit: { trust: trust({ identityVerified: true, blockchainAnchored: true, physicalBindingVerified: true }), artworkBlocked: false },
    bindingScanVerified: true,
    chainVerified: true,
    artworkMatches: true,
    slotMatches: true,
    installationEvidence: true,
    slotEligible: true,
  };
  it("allows only when every check passes", () => {
    expect(canActivateExhibition(ok).allow).toBe(true);
  });
  it.each([
    ["bindingScanVerified", "BINDING_SCAN_NOT_VERIFIED"],
    ["chainVerified", "CHAIN_NOT_VERIFIED"],
    ["artworkMatches", "ARTWORK_MISMATCH"],
    ["slotMatches", "SLOT_MISMATCH"],
    ["installationEvidence", "INSTALLATION_EVIDENCE_MISSING"],
    ["slotEligible", "SLOT_NOT_ELIGIBLE"],
  ] as const)("refuses when %s fails", (key, code) => {
    expect(canActivateExhibition({ ...ok, [key]: false }).reasons).toEqual([code]);
  });
  it("carries canExhibit's reasons too", () => {
    const d = canActivateExhibition({ ...ok, exhibit: { ...ok.exhibit, artworkBlocked: true } });
    expect(d.reasons).toContain("ARTWORK_BLOCKED");
  });
});
