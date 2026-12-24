import { describe, expect, it } from "vitest";

import { parsePhotoPublicIds, photoIdsInConditionFolder } from "@/features/physical-wall/condition-report-options";

describe("condition report photo ids (0124)", () => {
  it("splits on lines and commas, drops blanks and repeats, keeps order", () => {
    expect(parsePhotoPublicIds("artwall/condition/a\n artwall/condition/b ,artwall/condition/a,,\n")).toEqual([
      "artwall/condition/a",
      "artwall/condition/b",
    ]);
    expect(parsePhotoPublicIds("")).toEqual([]);
    expect(parsePhotoPublicIds(undefined)).toEqual([]);
  });

  it("accepts only ids inside the condition folder", () => {
    expect(photoIdsInConditionFolder(["artwall/condition/a", "artwall/condition/x/y"])).toBe(true);
    expect(photoIdsInConditionFolder([])).toBe(true);
    expect(photoIdsInConditionFolder(["artwall/ugc/a"])).toBe(false);
    expect(photoIdsInConditionFolder(["artwall/condition/../ugc/a"])).toBe(false);
  });
});
