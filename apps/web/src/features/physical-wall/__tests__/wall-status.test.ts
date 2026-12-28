import { describe, expect, it } from "vitest";

import { wallStatusCopy } from "@/features/physical-wall/wall-status";

describe("wallStatusCopy", () => {
  it("names the slot of a work that is hanging", () => {
    expect(wallStatusCopy({ slotLabel: "A1", wasHung: true })).toEqual({
      eyebrow: "On the wall · slot A1",
      position: "Slot A1",
      cameDown: false,
    });
  });

  it("calls a work archived only when it really hung and came down", () => {
    expect(wallStatusCopy({ slotLabel: "", wasHung: true })).toEqual({
      eyebrow: "No longer on the wall",
      position: "Archived",
      cameDown: true,
    });
  });

  it("does not call a never-hung work archived", () => {
    const copy = wallStatusCopy({ slotLabel: "", wasHung: false });
    expect(copy.eyebrow).toBe("Not on a wall right now");
    expect(copy.position).not.toBe("Archived");
    expect(copy.cameDown).toBe(false);
  });
});
