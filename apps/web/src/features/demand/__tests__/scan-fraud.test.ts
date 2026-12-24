import { describe, expect, it } from "vitest";

import { isLikelyBot, networkHash, scanDay, visitorHash } from "@/features/demand/scan-fraud";

const PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

describe("isLikelyBot (Bible §45)", () => {
  it("lets real phone browsers through", () => {
    expect(isLikelyBot(PHONE)).toBe(false);
    expect(isLikelyBot(IPHONE)).toBe(false);
  });

  it("flags a missing, blank or too-short user agent", () => {
    for (const ua of [null, undefined, "", "   ", "x", "Mozilla/5"]) expect(isLikelyBot(ua)).toBe(true);
  });

  it("flags crawlers, link previews, HTTP libraries and headless browsers", () => {
    for (const ua of [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "curl/8.5.0 with extra text",
      "Wget/1.21.4 (linux-gnu)",
      "python-requests/2.32.3",
      "axios/1.7.7 node client",
      "Go-http-client/2.0 something",
      "WhatsApp/2.24.25.80 A",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36",
    ]) {
      expect(isLikelyBot(ua)).toBe(true);
    }
  });
});

describe("visitor hashing (Bible §45, privacy per migration 0095)", () => {
  const secret = "test-secret";
  const day = "2026-12-24";

  it("is stable for the same visitor on the same day", () => {
    expect(visitorHash(secret, day, "203.0.113.7", PHONE)).toBe(visitorHash(secret, day, "203.0.113.7", PHONE));
  });

  it("changes with the day, the address, the browser and the secret", () => {
    const base = visitorHash(secret, day, "203.0.113.7", PHONE);
    expect(visitorHash(secret, "2026-12-25", "203.0.113.7", PHONE)).not.toBe(base);
    expect(visitorHash(secret, day, "203.0.113.8", PHONE)).not.toBe(base);
    expect(visitorHash(secret, day, "203.0.113.7", IPHONE)).not.toBe(base);
    expect(visitorHash("other-secret", day, "203.0.113.7", PHONE)).not.toBe(base);
  });

  it("never contains the address or the user agent, and keeps visitor and network hashes apart", () => {
    const v = visitorHash(secret, day, "203.0.113.7", PHONE);
    expect(v).toMatch(/^[0-9a-f]{32}$/);
    expect(v).not.toContain("203");
    expect(networkHash(secret, day, "203.0.113.7")).not.toBe(v);
  });

  it("rotates at midnight India time", () => {
    expect(scanDay(new Date("2026-12-24T18:29:00Z"))).toBe("2026-12-24");
    expect(scanDay(new Date("2026-12-24T18:31:00Z"))).toBe("2026-12-25");
  });
});
