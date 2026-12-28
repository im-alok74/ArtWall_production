import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { audiences, competitorDomains, faqs, howItWorks, painStages, services } from "@/config/content";
import { layers } from "@/config/platform";
import { PAYMENT_HOLD_COPY } from "@/features/orders/payment-hold-copy";

/**
 * Bible §82 with §A1: buyer-facing copy must not call the payment hold a
 * legally autonomous "escrow". Internal names (escrow_holds, escrow.ts,
 * EscrowSplitBreakdown) are fine; words a visitor or buyer reads are not.
 */
const ESCROW_WORD = /(?<![\w/])escrow(?![\w/])/i;

/** Every string under `value`, skipping `id` keys (anchors, not copy) and image objects. */
function strings(value: unknown, key = ""): string[] {
  if (key === "id" || key === "image") return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => strings(v, k));
  }
  return [];
}

/** Source text with comments and import lines removed, so only rendered strings remain. */
function renderedSource(relativePath: string): string {
  const source = readFileSync(resolve(__dirname, "../../..", relativePath), "utf8");
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*import\b/.test(line) && !/^\s*\/\//.test(line))
    .join("\n");
}

describe("payment hold copy", () => {
  it("never says escrow", () => {
    for (const sentence of Object.values(PAYMENT_HOLD_COPY)) {
      expect(sentence).not.toMatch(ESCROW_WORD);
      expect(sentence).toMatch(/held/i);
    }
  });

  it("keeps the email sentence lower-case, since it continues a sentence", () => {
    const first = PAYMENT_HOLD_COPY.orderConfirmedEmail.charAt(0);
    expect(first).toBe(first.toLowerCase());
  });

  it("keeps the word out of the public site copy", () => {
    const copy = strings({ services, howItWorks, audiences, painStages, competitorDomains, faqs, layers });
    expect(copy.length).toBeGreaterThan(20);
    expect(copy.filter((s) => ESCROW_WORD.test(s))).toEqual([]);
  });

  it("keeps the word out of the buyer pages and the order email", () => {
    for (const file of [
      "app/cart/page.tsx",
      "app/checkout/page.tsx",
      "features/escrow/split-breakdown.tsx",
      "features/physical-wall/notifications.ts",
    ]) {
      expect(renderedSource(file), file).not.toMatch(ESCROW_WORD);
    }
  });
});

describe("site copy on fees (Bible §12 revenue splits)", () => {
  it("quotes the secondary platform fee as 2.5%, not the old 5%", () => {
    const marketplace = services.find((s) => s.title === "Art Marketplace");
    expect(marketplace?.detail).toContain("2.5% platform fee");
    expect(marketplace?.detail).not.toMatch(/5% fee/);
  });
});
