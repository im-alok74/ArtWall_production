import { afterAll, describe, expect, it } from "vitest";

import { purgeTestData, q, tid } from "@/test/fixtures";
import { admitScans, recordScanDemand } from "@/features/demand/scan-signal";
import {
  MAX_SCANS_PER_IP_PER_WINDOW,
  MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY,
} from "@/features/demand/scan-fraud";

afterAll(purgeTestData);

const PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

let nextIp = 1;
/** A fresh documentation-range address per test, so tests never share a counter. */
function freshIp() {
  const n = nextIp++;
  return `198.51.${100 + Math.floor(Math.random() * 100)}.${n}`;
}
const request = (ip: string, ua: string | null = PHONE) =>
  new Headers({ "x-forwarded-for": ip, ...(ua === null ? {} : { "user-agent": ua }) });

async function signalCount(artworkId: string) {
  const [row] = await q<{ n: number }>(`select count(*)::int as n from demand_signals where artwork_id = $1`, [artworkId]);
  return row.n;
}

describe("scan fraud defence (Bible §45)", () => {
  it("counts a visitor's scans of one work at most N times a day", async () => {
    const art = tid("art");
    const h = request(freshIp());
    for (let i = 0; i < MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY + 4; i++) await recordScanDemand([art], "scan", h);
    expect(await signalCount(art)).toBe(MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY);

    // Another phone on the same network is another visitor.
    const other = request(h.get("x-forwarded-for")!, PHONE.replace("Pixel 8", "Pixel 9"));
    await recordScanDemand([art], "scan", other);
    expect(await signalCount(art)).toBe(MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY + 1);
  });

  it("never counts a bot or a request with no user agent", async () => {
    const art = tid("art");
    const ip = freshIp();
    await recordScanDemand([art], "scan", request(ip, null));
    await recordScanDemand([art], "scan", request(ip, "python-requests/2.32.3"));
    await recordScanDemand([art], "nfc_tap", request(ip, "Mozilla/5.0 (compatible; Googlebot/2.1)"));
    expect(await signalCount(art)).toBe(0);
  });

  it("caps one network address across every work, counting a multi-work scan once", async () => {
    const ip = freshIp();
    // One slot code covering three works is one scan against the network cap.
    const slot = [tid("art"), tid("art"), tid("art")];
    expect(await admitScans(slot, request(ip))).toEqual(slot);

    // A script cycling through codes (a new work each time, a new user agent each time).
    let admitted = 0;
    for (let i = 0; i < MAX_SCANS_PER_IP_PER_WINDOW + 5; i++) {
      const got = await admitScans([tid("art")], request(ip, `${PHONE} build/${i}`));
      admitted += got.length;
    }
    expect(admitted).toBe(MAX_SCANS_PER_IP_PER_WINDOW - 1);

    // A different network is unaffected.
    expect(await admitScans([tid("art")], request(freshIp()))).toHaveLength(1);
  });

  it("stores no raw address or user agent in the counters", async () => {
    const ip = freshIp();
    await admitScans([tid("art")], request(ip));
    const leaks = await q(`select key from rate_limits where key like $1 or key like $2`, [`%${ip}%`, "%Pixel%"]);
    expect(leaks).toEqual([]);
  });
});
