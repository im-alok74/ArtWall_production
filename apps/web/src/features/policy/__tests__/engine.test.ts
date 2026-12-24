import { describe, it, expect } from "vitest";
import {
  canPublishArtwork,
  canExhibit,
  canSecondarySell,
  canList,
  canMint,
  type TrustDimensions,
} from "../engine";

const FULL_TRUST: TrustDimensions = {
  identityVerified: true,
  physicalBindingVerified: true,
  blockchainAnchored: true,
  coaIssued: true,
  curationApproved: true,
};

const NO_TRUST: TrustDimensions = {
  identityVerified: false,
  physicalBindingVerified: false,
  blockchainAnchored: false,
  coaIssued: false,
  curationApproved: false,
};

const ARTIST_ONLY: TrustDimensions = { ...NO_TRUST, identityVerified: true };

describe("canPublishArtwork", () => {
  it("allows a complete artwork", () => {
    expect(canPublishArtwork({ hasTitle: true, hasImage: true }).allow).toBe(true);
  });
  it("denies a missing title or image", () => {
    expect(canPublishArtwork({ hasTitle: false, hasImage: true }).allow).toBe(false);
    expect(canPublishArtwork({ hasTitle: true, hasImage: false }).allow).toBe(false);
  });
});

// BE-3.04: section-14 hard gate — exhibitable only when BOTH physical binding
// is verified AND blockchain provenance is anchored. All four combinations.
describe("canExhibit (section 14 hard gate)", () => {
  it("denies a blocked artwork whatever its trust dimensions say", () => {
    const d = canExhibit({ artworkBlocked: true, trust: FULL_TRUST });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(["ARTWORK_BLOCKED"]);
  });
  it("denies an unverified artist even when bound and anchored", () => {
    const d = canExhibit({ artworkBlocked: false, trust: { ...FULL_TRUST, identityVerified: false } });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(["IDENTITY_NOT_VERIFIED"]);
  });
  it("denies when neither is verified", () => {
    const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, physicalBindingVerified: false, blockchainAnchored: false } });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(
      expect.arrayContaining(["PHYSICAL_BINDING_NOT_VERIFIED", "BLOCKCHAIN_NOT_ANCHORED"])
    );
  });
  it("denies when only physical binding is verified", () => {
    const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, physicalBindingVerified: true, blockchainAnchored: false } });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(["BLOCKCHAIN_NOT_ANCHORED"]);
  });
  it("denies when only blockchain is anchored", () => {
    const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, physicalBindingVerified: false, blockchainAnchored: true } });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(["PHYSICAL_BINDING_NOT_VERIFIED"]);
  });
  it("allows only when both are verified", () => {
    const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, physicalBindingVerified: true, blockchainAnchored: true } });
    expect(d.allow).toBe(true);
    expect(d.reasons).toEqual([]);
  });

  // BC-3.15: when the caller supplies the granular provenanceLevel/bindingLevel
  // (BC-3.08/3.12), the gate enforces the stricter real-state bar instead of
  // the plain existence-only booleans.
  describe("with granular BC-3.08/3.12 levels", () => {
    it("denies P2 (commitment pending, not yet anchored) even if blockchainAnchored boolean were true", () => {
      const d = canExhibit({
        artworkBlocked: false,
        trust: { ...ARTIST_ONLY, bindingLevel: "B2", provenanceLevel: "P2", blockchainAnchored: true, physicalBindingVerified: true },
      });
      expect(d.allow).toBe(false);
      expect(d.reasons).toContain("BLOCKCHAIN_NOT_ANCHORED");
    });

    it("allows P3 (anchored) with B2 (bound)", () => {
      const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, bindingLevel: "B2", provenanceLevel: "P3" } });
      expect(d.allow).toBe(true);
    });

    it("allows P4 (minted) with B3 (crypto-verified)", () => {
      const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, bindingLevel: "B3", provenanceLevel: "P4" } });
      expect(d.allow).toBe(true);
    });

    it("denies B1 (provisioned, not bound) even at P4", () => {
      const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, bindingLevel: "B1", provenanceLevel: "P4" } });
      expect(d.allow).toBe(false);
      expect(d.reasons).toContain("PHYSICAL_BINDING_NOT_VERIFIED");
    });

    it("denies B0/P0", () => {
      const d = canExhibit({ artworkBlocked: false, trust: { ...ARTIST_ONLY, bindingLevel: "B0", provenanceLevel: "P0" } });
      expect(d.allow).toBe(false);
      expect(d.reasons).toEqual(
        expect.arrayContaining(["PHYSICAL_BINDING_NOT_VERIFIED", "BLOCKCHAIN_NOT_ANCHORED"]),
      );
    });
  });
});

describe("canSecondarySell", () => {
  it("allows a published, verified, blockchain-approved work", () => {
    expect(canSecondarySell({ trust: FULL_TRUST, isPublished: true, artworkBlocked: false }).allow).toBe(true);
  });
  it("denies an unpublished work", () => {
    expect(canSecondarySell({ trust: FULL_TRUST, isPublished: false, artworkBlocked: false }).reasons).toContain(
      "ARTWORK_NOT_PUBLISHED"
    );
  });
  it("denies without identity verification", () => {
    expect(
      canSecondarySell({ trust: { ...FULL_TRUST, identityVerified: false }, isPublished: true, artworkBlocked: false }).reasons
    ).toContain("IDENTITY_NOT_VERIFIED");
  });
  it("does not need a COA once provenance is approved (§2: Any COA)", () => {
    expect(
      canSecondarySell({ trust: { ...FULL_TRUST, coaIssued: false }, isPublished: true, artworkBlocked: false }).allow
    ).toBe(true);
  });
  it("denies a holographic COA with no blockchain record (rule 7)", () => {
    expect(
      canSecondarySell({ trust: { ...FULL_TRUST, blockchainAnchored: false }, isPublished: true, artworkBlocked: false }).reasons
    ).toEqual(["BLOCKCHAIN_NOT_ANCHORED"]);
  });
});

describe("blocked artworks", () => {
  it("canSecondarySell and canList refuse a staff-blocked work", () => {
    expect(canSecondarySell({ trust: FULL_TRUST, isPublished: true, artworkBlocked: true }).reasons).toContain("ARTWORK_BLOCKED");
    expect(canList({ trust: FULL_TRUST, isPublished: true, alreadyListed: false, artworkBlocked: true }).reasons).toContain("ARTWORK_BLOCKED");
  });
});

describe("canList", () => {
  it("allows a published, verified, curated, unlisted work", () => {
    expect(canList({ trust: FULL_TRUST, isPublished: true, alreadyListed: false, artworkBlocked: false }).allow).toBe(true);
  });
  it("denies without curation approval", () => {
    expect(
      canList({ trust: { ...FULL_TRUST, curationApproved: false }, isPublished: true, alreadyListed: false, artworkBlocked: false })
        .reasons
    ).toContain("CURATION_NOT_APPROVED");
  });
  it("denies a work already listed", () => {
    expect(canList({ trust: FULL_TRUST, isPublished: true, alreadyListed: true, artworkBlocked: false }).reasons).toContain(
      "ALREADY_LISTED"
    );
  });
});

describe("canMint", () => {
  it("allows a verified, COA'd, not-yet-minted work", () => {
    expect(canMint({ trust: FULL_TRUST, alreadyMinted: false }).allow).toBe(true);
  });
  it("denies a work already minted", () => {
    expect(canMint({ trust: FULL_TRUST, alreadyMinted: true }).reasons).toContain("ALREADY_MINTED");
  });
  it("denies without a COA", () => {
    expect(canMint({ trust: { ...FULL_TRUST, coaIssued: false }, alreadyMinted: false }).reasons).toContain(
      "COA_NOT_ISSUED"
    );
  });
});

/**
 * BE-3.02: the full Master Eligibility Matrix. Every cell of every
 * combination of the dimensions each gate actually reads (confirmed by
 * reading engine.ts above, not assumed) — not just the hand-picked examples
 * above. `identityVerified`/`physicalBindingVerified` not read by a given
 * gate are held at FULL_TRUST's value throughout that gate's block, so a
 * failing assertion can only be caused by the dimension under test.
 */
function expectReasons(allow: boolean, present: string[], absent: string[]) {
  return (reasons: string[]) => {
    expect(allow ? reasons.length === 0 : reasons.length > 0).toBe(true);
    for (const code of present) expect(reasons).toContain(code);
    for (const code of absent) expect(reasons).not.toContain(code);
  };
}

// Bible §2: resale is gated on blockchain provenance, not on the COA (rule 7:
// a holographic COA is not blockchain provenance; "Any" COA once approved).
describe("Master Eligibility Matrix: canSecondarySell (isPublished x identityVerified x blockchainAnchored)", () => {
  const CASES: Array<[boolean, boolean, boolean]> = [
    [true, true, true],
    [true, true, false],
    [true, false, true],
    [true, false, false],
    [false, true, true],
    [false, true, false],
    [false, false, true],
    [false, false, false],
  ];
  it.each(CASES)(
    "isPublished=%s identityVerified=%s blockchainAnchored=%s",
    (isPublished, identityVerified, blockchainAnchored) => {
      const d = canSecondarySell({
        // coaIssued is off throughout: it must not change the answer.
        trust: { ...FULL_TRUST, coaIssued: false, identityVerified, blockchainAnchored },
        isPublished,
        artworkBlocked: false,
      });
      const check = expectReasons(
        isPublished && identityVerified && blockchainAnchored,
        [
          ...(!isPublished ? ["ARTWORK_NOT_PUBLISHED"] : []),
          ...(!identityVerified ? ["IDENTITY_NOT_VERIFIED"] : []),
          ...(!blockchainAnchored ? ["BLOCKCHAIN_NOT_ANCHORED"] : []),
        ],
        [
          ...(isPublished ? ["ARTWORK_NOT_PUBLISHED"] : []),
          ...(identityVerified ? ["IDENTITY_NOT_VERIFIED"] : []),
          ...(blockchainAnchored ? ["BLOCKCHAIN_NOT_ANCHORED"] : []),
          "COA_NOT_ISSUED",
        ]
      );
      check(d.reasons);
    }
  );
});

describe("Master Eligibility Matrix: canList (isPublished x identityVerified x curationApproved x alreadyListed)", () => {
  const BOOLS = [true, false];
  const CASES: Array<[boolean, boolean, boolean, boolean]> = [];
  for (const isPublished of BOOLS)
    for (const identityVerified of BOOLS)
      for (const curationApproved of BOOLS)
        for (const alreadyListed of BOOLS)
          CASES.push([isPublished, identityVerified, curationApproved, alreadyListed]);

  it.each(CASES)(
    "isPublished=%s identityVerified=%s curationApproved=%s alreadyListed=%s",
    (isPublished, identityVerified, curationApproved, alreadyListed) => {
      const d = canList({
        trust: { ...FULL_TRUST, identityVerified, curationApproved },
        isPublished,
        alreadyListed,
        artworkBlocked: false,
      });
      const shouldAllow = isPublished && identityVerified && curationApproved && !alreadyListed;
      expect(d.allow).toBe(shouldAllow);
      if (!isPublished) expect(d.reasons).toContain("ARTWORK_NOT_PUBLISHED");
      else expect(d.reasons).not.toContain("ARTWORK_NOT_PUBLISHED");
      if (!identityVerified) expect(d.reasons).toContain("IDENTITY_NOT_VERIFIED");
      else expect(d.reasons).not.toContain("IDENTITY_NOT_VERIFIED");
      if (!curationApproved) expect(d.reasons).toContain("CURATION_NOT_APPROVED");
      else expect(d.reasons).not.toContain("CURATION_NOT_APPROVED");
      if (alreadyListed) expect(d.reasons).toContain("ALREADY_LISTED");
      else expect(d.reasons).not.toContain("ALREADY_LISTED");
    }
  );
});

describe("Master Eligibility Matrix: canMint (identityVerified x coaIssued x alreadyMinted)", () => {
  const BOOLS = [true, false];
  const CASES: Array<[boolean, boolean, boolean]> = [];
  for (const identityVerified of BOOLS)
    for (const coaIssued of BOOLS)
      for (const alreadyMinted of BOOLS) CASES.push([identityVerified, coaIssued, alreadyMinted]);

  it.each(CASES)(
    "identityVerified=%s coaIssued=%s alreadyMinted=%s",
    (identityVerified, coaIssued, alreadyMinted) => {
      const d = canMint({ trust: { ...FULL_TRUST, identityVerified, coaIssued }, alreadyMinted });
      const shouldAllow = identityVerified && coaIssued && !alreadyMinted;
      expect(d.allow).toBe(shouldAllow);
      if (!identityVerified) expect(d.reasons).toContain("IDENTITY_NOT_VERIFIED");
      if (!coaIssued) expect(d.reasons).toContain("COA_NOT_ISSUED");
      if (alreadyMinted) expect(d.reasons).toContain("ALREADY_MINTED");
    }
  );
});
