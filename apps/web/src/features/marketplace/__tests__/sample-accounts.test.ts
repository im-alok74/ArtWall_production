import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isSampleArtworkId,
  isSampleEmail,
  publicIdentity,
  SAMPLE_ARTWORK_ID_PREFIX,
  SAMPLE_EMAIL_DOMAIN,
  SAMPLE_ID_LIKE,
} from "@/features/marketplace/sample-accounts";
import { deriveArtistLevel } from "@/features/policy/artist-level";
import { canCreateOffer, canPrimarySell } from "@/features/policy/engine";

/**
 * Showcase sample accounts: how they are recognised, and that the central
 * gates refuse them. The DB suite (sample-accounts.db.test.ts) covers the
 * cart, checkout, offers and public reads end to end.
 */

const seed = readFileSync(resolve(__dirname, "../../../../scripts/seed-showcase.mjs"), "utf8");

describe("sample markers", () => {
  it("match what seed-showcase.mjs writes, so the two cannot drift", () => {
    expect(seed).toContain(`export const SHOWCASE_PREFIX = "${SAMPLE_ARTWORK_ID_PREFIX}";`);
    expect(seed).toContain(`email: \`artist\${index}${SAMPLE_EMAIL_DOMAIN}\``);
  });

  it("the seed no longer marks sample artists identity verified", () => {
    expect(seed).not.toMatch(/identity_verified\s*=\s*true/);
    expect(seed).not.toMatch(/artist_verification_status\s*=\s*'approved'/);
  });

  it("recognises a sample email, case and whitespace aside", () => {
    expect(isSampleEmail("artist7@showcase.artwall.test")).toBe(true);
    expect(isSampleEmail(" Artist7@Showcase.ArtWall.Test ")).toBe(true);
    expect(isSampleEmail("asha@example.com")).toBe(false);
    // A look-alike domain is not the reserved one.
    expect(isSampleEmail("asha@showcase.artwall.test.example.com")).toBe(false);
    expect(isSampleEmail(null)).toBe(false);
    expect(isSampleEmail(undefined)).toBe(false);
  });

  it("recognises a sample artwork id by its prefix only", () => {
    expect(isSampleArtworkId("show_abc123")).toBe(true);
    expect(isSampleArtworkId("showcase")).toBe(false);
    expect(isSampleArtworkId("0b7c1f3e-8a2d-4c55-9e1a-2f6d7c8b9a01")).toBe(false);
    expect(isSampleArtworkId(null)).toBe(false);
  });

  it("escapes the LIKE wildcard in the id prefix", () => {
    expect(SAMPLE_ID_LIKE).toBe("show\\_%");
  });
});

describe("public identity of a sample account", () => {
  const verified = { identityVerified: true, artistVerificationStatus: "approved" };

  it("is never verified, whatever the row says", () => {
    expect(publicIdentity(verified, true)).toEqual({ identityVerified: false, artistVerificationStatus: "unverified" });
  });

  it("leaves a real artist's identity untouched", () => {
    expect(publicIdentity(verified, false)).toBe(verified);
  });

  // Bible §4: the A-ladder is cumulative, so a sample stays at A0 even with a
  // published portfolio. No "Identity verified" label can come out of it.
  it("keeps a sample at A0 on the artist ladder", () => {
    const summary = deriveArtistLevel({
      ...publicIdentity(verified, true),
      portfolioPublished: true,
      endorsementStatus: "curator_verified",
    });
    expect(summary.level).toBe("A0");
    expect(summary.label).not.toBe("Identity verified");
  });
});

describe("PolicyEngine gates", () => {
  const trust = {
    identityVerified: true,
    physicalBindingVerified: false,
    blockchainAnchored: false,
    coaIssued: false,
    curationApproved: false,
  };
  const sale = { trust, isPublished: true, artworkBlocked: false, availability: "available", hasPrice: true };
  const offer = { artworkBlocked: false, isPublished: true, availability: "available", offerorIsOwner: false };

  it("refuses a primary sale of a sample work", () => {
    expect(canPrimarySell(sale)).toEqual({ allow: true, reasons: [] });
    expect(canPrimarySell({ ...sale, sampleAccount: true })).toEqual({ allow: false, reasons: ["SAMPLE_ACCOUNT"] });
  });

  it("refuses an offer on a sample work", () => {
    expect(canCreateOffer(offer).allow).toBe(true);
    expect(canCreateOffer({ ...offer, sampleAccount: true })).toEqual({ allow: false, reasons: ["SAMPLE_ACCOUNT"] });
  });
});
