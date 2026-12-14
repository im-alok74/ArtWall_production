import { describe, expect, it } from "vitest";

import { bypassesTakeover } from "@/lib/admin-takeover";

describe("bypassesTakeover", () => {
  it("lets admins reach the work screens the admin shell links to", () => {
    expect(bypassesTakeover("/physical-wall/ops")).toBe(true);
    expect(bypassesTakeover("/physical-wall/ops/perk")).toBe(true);
    expect(bypassesTakeover("/wall-manager")).toBe(true);
    expect(bypassesTakeover("/virtual/vb_123")).toBe(true);
  });

  it("keeps the existing exemptions", () => {
    expect(bypassesTakeover("/admin/tiles")).toBe(true);
    expect(bypassesTakeover("/api/cron/chain-outbox")).toBe(true);
  });

  it("still takes over the public site and lookalike paths", () => {
    for (const path of ["/", "/discover", "/virtual", "/physical-wall", "/physical-wall/opsx", "/wall-managers", "/virtual/a/b", "/admin"]) {
      expect(bypassesTakeover(path)).toBe(false);
    }
  });
});
