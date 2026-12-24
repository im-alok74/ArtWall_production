import { describe, it, expect } from "vitest";
import {
  LIFECYCLE_STATES,
  LIFECYCLE_TRANSITIONS,
  COMMERCE_STATES,
  COMMERCE_TRANSITIONS,
  EXHIBITION_STATES,
  EXHIBITION_TRANSITIONS,
  CUSTODY_STATES,
  CUSTODY_TRANSITIONS,
  canTransitionArtwork,
  assertArtworkTransition,
  commerceStatesInto,
  COMMERCE_AFTER_UNWOUND_SALE,
  commerceForAvailability,
  IllegalArtworkTransitionError,
} from "../state-machine";

/**
 * BE-3.07: the artwork state machine's four orthogonal domains. Each domain's
 * full transition table is exercised exhaustively (every (from, to) pair,
 * not just the legal ones) so an accidental new edge is caught the moment
 * someone adds one to the map without a matching test.
 */
const DOMAINS = [
  { name: "lifecycle" as const, states: LIFECYCLE_STATES, transitions: LIFECYCLE_TRANSITIONS },
  { name: "commerce" as const, states: COMMERCE_STATES, transitions: COMMERCE_TRANSITIONS },
  { name: "exhibition" as const, states: EXHIBITION_STATES, transitions: EXHIBITION_TRANSITIONS },
  { name: "custody" as const, states: CUSTODY_STATES, transitions: CUSTODY_TRANSITIONS },
].map((d) => ({ ...d, transitions: d.transitions as Record<string, readonly string[]> }));

for (const { name, states, transitions } of DOMAINS) {
  describe(`${name} domain`, () => {
    for (const from of states) {
      for (const to of states) {
        const legal = transitions[from].includes(to);
        it(`${from} -> ${to} is ${legal ? "legal" : "illegal"}`, () => {
          expect(canTransitionArtwork(name, from, to)).toBe(legal);
          if (legal) {
            expect(() => assertArtworkTransition(name, from, to)).not.toThrow();
          } else {
            expect(() => assertArtworkTransition(name, from, to)).toThrow(IllegalArtworkTransitionError);
          }
        });
      }
    }
  });
}

describe("IllegalArtworkTransitionError", () => {
  it("names the domain and both states", () => {
    try {
      assertArtworkTransition("commerce", "sold", "withdrawn");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalArtworkTransitionError);
      const err = error as IllegalArtworkTransitionError;
      expect(err.domain).toBe("commerce");
      expect(err.from).toBe("sold");
      expect(err.to).toBe("withdrawn");
    }
  });
});

describe("commerce on a sale and its refund (Bible §18)", () => {
  it("a sale can come from an unlisted or a listed work, never a withdrawn one", () => {
    expect(commerceStatesInto("sold")).toEqual(["unlisted", "listed"]);
  });

  it("a refund that unwinds the sale puts the work back on the market", () => {
    expect(COMMERCE_AFTER_UNWOUND_SALE).toBe("listed");
    expect(canTransitionArtwork("commerce", "sold", COMMERCE_AFTER_UNWOUND_SALE)).toBe(true);
  });
});

describe("commerce on a hand-set availability (Bible §18)", () => {
  it("marking a work sold offline sells it in the commerce domain", () => {
    expect(commerceForAvailability("unlisted", "sold")).toBe("sold");
    expect(commerceForAvailability("listed", "sold")).toBe("sold");
    expect(commerceForAvailability("sold", "sold")).toBe("sold");
  });

  it("taking a sold work back to available or reserved unwinds the sale like a refund", () => {
    expect(commerceForAvailability("sold", "available")).toBe(COMMERCE_AFTER_UNWOUND_SALE);
    expect(commerceForAvailability("sold", "reserved")).toBe(COMMERCE_AFTER_UNWOUND_SALE);
  });

  it("a hold or a return to available leaves an unsold work where it is", () => {
    expect(commerceForAvailability("unlisted", "reserved")).toBe("unlisted");
    expect(commerceForAvailability("listed", "available")).toBe("listed");
    expect(commerceForAvailability("listed", "reserved")).toBe("listed");
  });

  it("a withdrawn work goes back to unlisted, and cannot be marked sold straight away", () => {
    expect(commerceForAvailability("withdrawn", "available")).toBe("unlisted");
    expect(() => commerceForAvailability("withdrawn", "sold")).toThrow(IllegalArtworkTransitionError);
  });
});
