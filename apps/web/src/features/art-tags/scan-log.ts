import "server-only";

import { and, eq, gte, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { artTagScans } from "@/lib/db/schema";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { newId } from "@/features/physical-wall/actions/shared";
import { TAMPER_REASONS, TAMPER_THRESHOLD, TAMPER_WINDOW_MS, type RejectedScanReason } from "@/features/art-tags/admin-logic";

/**
 * Failed and revoked scans, kept so the Blockchain Admin NFC manager can show a
 * tag being probed (Bible rule 46: the chip's keys are only as safe as our
 * view of who is trying them). Like a verified scan, a row is only "this tag,
 * this time, this outcome": no IP address or user agent is stored.
 *
 * The rows come from a public page, so each IP gets at most 20 stored failures
 * per tag per 10 minutes. That is far above the alert threshold, so an attack
 * still raises its alert before the cap starts dropping rows.
 */
const STORE_LIMIT = { limit: 20, windowMs: 10 * 60 * 1000 };

/** Store one rejected scan and, when the tag crosses the tamper threshold, tell the admins once. */
export async function recordRejectedScan(tagId: string, reason: RejectedScanReason): Promise<void> {
  try {
    const room = await limitRequest(`tag-scan-rejected:${tagId}`, STORE_LIMIT);
    if (!room.ok) return;
    await db.insert(artTagScans).values({ id: newId("tscan"), tagId, verified: false, reason });
    if ((TAMPER_REASONS as readonly string[]).includes(reason)) await alertIfTampered(tagId);
  } catch (error) {
    // Logging a failed scan must never turn the scan page into an error page.
    console.error("[art-tags] Could not record a rejected scan", tagId, error);
  }
}

/** Bad signatures and replays on this tag in the last 24 hours. */
export async function recentTamperCount(tagId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(artTagScans)
    .where(
      and(
        eq(artTagScans.tagId, tagId),
        eq(artTagScans.verified, false),
        inArray(artTagScans.reason, [...TAMPER_REASONS]),
        gte(artTagScans.scannedAt, new Date(now.getTime() - TAMPER_WINDOW_MS)),
      ),
    );
  return row?.n ?? 0;
}

/**
 * More than TAMPER_THRESHOLD bad signatures or replays in 24 hours raises one
 * alert. alertAdmins dedupes on the key, and the key carries the UTC day, so a
 * tag under steady attack produces one message a day, not one per scan.
 */
async function alertIfTampered(tagId: string): Promise<void> {
  const n = await recentTamperCount(tagId);
  if (n <= TAMPER_THRESHOLD) return;
  const day = new Date().toISOString().slice(0, 10);
  await alertAdmins(
    `nfc.tamper:${tagId}:${day}`,
    "An NFC tag is failing its security check repeatedly",
    `Tag ${tagId} has had ${n} scans with a bad signature or a replayed counter in the last 24 hours. Someone may be copying or probing the chip. Open the tag in Blockchain Admin > NFC & QR tags to see its scan history, and revoke or replace it if the chip is compromised.`,
  );
}
