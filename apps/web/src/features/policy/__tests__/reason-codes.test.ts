import { describe, it, expect } from "vitest";

import type { ReasonCode } from "../engine";
import { explainReasons, REASON_COPY } from "../reason-codes";

// The set of codes engine.ts's Decision can ever contain, kept in sync by
// hand since ReasonCode is a string union with no runtime values to iterate.
const ALL_REASON_CODES: ReasonCode[] = [
  "IDENTITY_NOT_VERIFIED",
  "PHYSICAL_BINDING_NOT_VERIFIED",
  "BLOCKCHAIN_NOT_ANCHORED",
  "COA_NOT_ISSUED",
  "CURATION_NOT_APPROVED",
  "ARTWORK_NOT_PUBLISHED",
  "ALREADY_LISTED",
  "ALREADY_MINTED",
    "ARTWORK_BLOCKED",
  "NOT_AVAILABLE",
  "NO_PRICE",
  "NOT_OWNER",
  "OWN_ARTWORK",
  "OPEN_ORDER",
  "BINDING_SCAN_NOT_VERIFIED",
  "CHAIN_NOT_VERIFIED",
  "ARTWORK_MISMATCH",
  "SLOT_MISMATCH",
  "INSTALLATION_EVIDENCE_MISSING",
  "SLOT_NOT_ELIGIBLE",
];

describe("REASON_COPY", () => {
  it("has non-empty copy for every reason code the engine can return", () => {
    for (const code of ALL_REASON_CODES) {
      expect(REASON_COPY[code]).toBeTruthy();
    }
  });
});

describe("explainReasons", () => {
  it("turns codes into sentences with the step that fixes them, never the code itself", () => {
    const text = explainReasons(["IDENTITY_NOT_VERIFIED", "PHYSICAL_BINDING_NOT_VERIFIED", "BLOCKCHAIN_NOT_ANCHORED"]);
    expect(text).toContain("Anchor its certificate in Studio > Certificates.");
    expect(text).toContain("Bind a tag to the work in Studio > Tags.");
    expect(text).toContain("Studio > Settings");
    expect(text).not.toMatch(/[A-Z]+_[A-Z_]+/);
  });

  it("covers every code without leaking it, and says each reason once", () => {
    for (const code of ALL_REASON_CODES) {
      const text = explainReasons([code, code]);
      expect(text).not.toContain(code);
      expect(text.split(REASON_COPY[code]).length).toBe(2);
    }
  });
});
