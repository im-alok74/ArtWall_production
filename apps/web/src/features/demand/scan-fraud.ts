import { createHmac } from "node:crypto";

/**
 * Bible §45: "A thousand automated scans must not equal a thousand real
 * visitors." The pure half of the scan guard: who looks like a bot, and how a
 * visitor is recognised without keeping who they are.
 *
 * Privacy (migration 0095 stopped storing scan IPs on purpose): nothing here
 * keeps an IP or a user agent. A visitor is an HMAC of (day, IP, user agent)
 * under a server secret. The day is part of the input, so the same phone gets
 * a new, unlinkable hash every day: the hash can count today's scans and
 * nothing else. Without the secret a hash cannot be reversed or confirmed by
 * guessing an IP.
 */

/** How often one visitor's scans of one work can count, per day. */
export const MAX_SCANS_PER_VISITOR_PER_ARTWORK_PER_DAY = 3;

/**
 * How many scans one network address can turn into demand in a window, across
 * every artwork. A gallery's shared wifi is many real people behind one
 * address, so this is generous; a script looping on a list of codes is not.
 */
export const MAX_SCANS_PER_IP_PER_WINDOW = 60;
export const IP_WINDOW_MS = 10 * 60 * 1000;

/**
 * Clients that are never a person standing at a wall: crawlers, link
 * previews (a code's URL pasted into a chat app is fetched by the app), HTTP
 * libraries and headless browsers.
 */
const BOT_UA =
  /bot\b|bot\/|crawl|spider|slurp|archiver|curl\/|wget|python|httpie|libwww|okhttp|go-http-client|java\/|axios|node-fetch|undici|got \(|headless|phantomjs|puppeteer|playwright|selenium|scrapy|facebookexternalhit|whatsapp|telegrambot|discordbot|slackbot|preview|monitor|uptime|pingdom|lighthouse/i;

/** A user agent shorter than this is not a real browser. */
const MIN_UA_LENGTH = 12;

/** Missing, blank, too short to be a browser, or a known automated client. */
export function isLikelyBot(userAgent: string | null | undefined): boolean {
  const ua = userAgent?.trim() ?? "";
  if (ua.length < MIN_UA_LENGTH) return true;
  return BOT_UA.test(ua);
}

/**
 * The calendar day in India (venues are in India), as YYYY-MM-DD. The hash
 * rotates at local midnight rather than at 05:30 in the morning.
 */
export function scanDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function hmac(secret: string, parts: string[]): string {
  return createHmac("sha256", `${secret}:demand-scan:v1`).update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

/** One visitor, for one day: HMAC(secret, day, IP, user agent). */
export function visitorHash(secret: string, day: string, ip: string, userAgent: string): string {
  return hmac(secret, ["visitor", day, ip, userAgent]);
}

/** One network address, for one day, for the velocity cap. */
export function networkHash(secret: string, day: string, ip: string): string {
  return hmac(secret, ["network", day, ip]);
}
