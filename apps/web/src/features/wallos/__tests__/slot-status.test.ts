import { describe, expect, it } from "vitest";

import {
  canChangeSlotStatus,
  isSlotStatus,
  SLOT_STATUSES,
  slotAcceptsExhibition,
} from "@/features/wallos/slot-status";

describe("slot status rules (Bible §69 invariant 15)", () => {
  it("only an active slot accepts an exhibition", () => {
    expect(SLOT_STATUSES.filter(slotAcceptsExhibition)).toEqual(["active"]);
  });

  it("active and paused move freely between each other and into decommissioned", () => {
    expect(canChangeSlotStatus("active", "paused")).toBe(true);
    expect(canChangeSlotStatus("paused", "active")).toBe(true);
    expect(canChangeSlotStatus("active", "decommissioned")).toBe(true);
    expect(canChangeSlotStatus("paused", "decommissioned")).toBe(true);
  });

  it("decommissioned is terminal, and a no-op change is not a change", () => {
    expect(canChangeSlotStatus("decommissioned", "active")).toBe(false);
    expect(canChangeSlotStatus("decommissioned", "paused")).toBe(false);
    for (const s of SLOT_STATUSES) expect(canChangeSlotStatus(s, s)).toBe(false);
  });

  it("recognises only the three statuses", () => {
    expect(isSlotStatus("paused")).toBe(true);
    expect(isSlotStatus("retired")).toBe(false);
    expect(isSlotStatus(undefined)).toBe(false);
  });
});
