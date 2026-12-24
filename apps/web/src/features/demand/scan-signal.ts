import "server-only";

import { headers } from "next/headers";

import { recordDemandSignal, type SignalType } from "@/features/demand/signals";
import {
  IP_WINDOW_MS,
  isLikelyBot,
  MAX_SCANS_PER_IP_PER_WINDOW,
  MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY,
  networkHash,
  scanDay,
  visitorHash,
} from "@/features/demand/scan-fraud";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { serverSecret } from "@/lib/server-secret";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Bible §45 fraud defence, the gate between a scan and a demand signal.
 *
 * A scan becomes a signal only when:
 *   1. the client does not look automated (no user agent, or a known bot);
 *   2. its network address is under the velocity cap, counted once per scan
 *      however many works the code covers (a slot code shows several);
 *   3. this visitor (a daily-rotating hash, see scan-fraud.ts) has scanned
 *      this work fewer than MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY times
 *      today.
 *
 * The counters go through the shared rate limiter, keyed by the HMAC hashes
 * only (the limiter hashes its keys again before storing them), so no raw IP
 * or user agent is written anywhere. Store down means no signal: demand is
 * telemetry, and an uncounted scan is the safe side of §45.
 *
 * Returns the ids that were admitted. Never throws; a refused scan is simply
 * not counted, and the visitor is still sent on to the page they scanned for.
 */
export async function admitScans(artworkIds: readonly string[], h?: Headers, now = new Date()): Promise<string[]> {
  try {
    if (artworkIds.length === 0) return [];
    const request = h ?? (await headers());
    const userAgent = request.get("user-agent");
    if (isLikelyBot(userAgent)) return [];

    const secret = serverSecret("demand scan hashing");
    const day = scanDay(now);
    const ip = clientIp(request);

    const network = await checkRateLimit(`demand-scan:net:${networkHash(secret, day, ip)}`, {
      limit: MAX_SCANS_PER_IP_PER_WINDOW,
      windowMs: IP_WINDOW_MS,
    });
    if (!network.ok) return [];

    const visitor = visitorHash(secret, day, ip, userAgent ?? "");
    const admitted: string[] = [];
    for (const artworkId of new Set(artworkIds)) {
      const seen = await checkRateLimit(`demand-scan:visitor:${visitor}:${artworkId}`, {
        limit: MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY,
        windowMs: DAY_MS,
      });
      if (seen.ok) admitted.push(artworkId);
    }
    return admitted;
  } catch (error) {
    console.error("[demand] scan guard unavailable; scan not counted", error);
    return [];
  }
}

/** Run the guard, then record one signal per admitted work. Fire-and-forget, like recordDemandSignal. */
export async function recordScanDemand(
  artworkIds: readonly string[],
  signalType: Extract<SignalType, "scan" | "nfc_tap">,
  h?: Headers
): Promise<void> {
  const admitted = await admitScans(artworkIds, h);
  await Promise.all(admitted.map((id) => recordDemandSignal(id, signalType)));
}
