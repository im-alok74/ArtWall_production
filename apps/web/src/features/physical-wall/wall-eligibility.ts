import "server-only";

import { canExhibit, type Decision, type TrustDimensions } from "@/features/policy/engine";
import { logPolicyDecision } from "@/features/policy/log";
import { explainReasons } from "@/features/policy/reason-codes";
import { isArtworkBlocked, loadTrustDimensions } from "@/features/policy/trust";
import { PreconditionError } from "@/features/physical-wall/actions/shared";
import { getSql } from "@/lib/db";

/**
 * Can this catalogued artwork hang on the physical wall? (§119, rules 17, 18,
 * 19, 41.)
 *
 * One answer for every step that puts a work on a slot: choosing it in the
 * booking flow, holding the slots, starting payment and the go-live at the
 * counter. The rules are canExhibit's (artist identity, binding at least B2,
 * provenance at least P3, no staff block); this only adds the one fact the
 * wall needs on top: a sold work belongs to its buyer, so it is not the
 * artist's to hang. Checking the same thing before money is taken is what
 * stops an artist paying for a slot their work can never go live on.
 *
 * A booking with no artwork yet ("Decide later") never reaches here.
 */
export interface WallDecision {
  decision: Decision;
  trust: TrustDimensions;
  artworkBlocked: boolean;
  sold: boolean;
}

export async function wallExhibitDecision(artworkId: string): Promise<WallDecision> {
  const sql = getSql();
  const [artworkBlocked, trust, rows] = await Promise.all([
    isArtworkBlocked(artworkId),
    loadTrustDimensions(artworkId),
    sql`select status from artworks where id = ${artworkId} limit 1`,
  ]);
  const sold = (rows as { status: string | null }[])[0]?.status === "sold";
  const gate = canExhibit({ trust, artworkBlocked });
  const reasons = sold ? [...gate.reasons, "NOT_AVAILABLE" as const] : gate.reasons;
  return { decision: { allow: reasons.length === 0, reasons }, trust, artworkBlocked, sold };
}

/** The refusal in plain words: which work, what is wrong, and the step that fixes it. */
export function wallRefusal(title: string | null, decision: Decision): string {
  const subject = title ? `"${title}"` : "This artwork";
  return `${subject} can't go on the wall yet. ${explainReasons(decision.reasons)}`;
}

/**
 * Refuse, with the reason, if any of these artworks cannot hang on the wall.
 * Every refusal is written to the policy decision log (BE-3.06).
 */
export async function assertWallEligible(
  artworkIds: string[],
  opts: { actorId: string; context: Record<string, unknown> }
): Promise<void> {
  const ids = [...new Set(artworkIds.filter(Boolean))];
  if (ids.length === 0) return;

  const titles = (await getSql()`
    select id, title from artworks where id = any(${ids}::text[])
  `) as { id: string; title: string | null }[];
  const titleOf = new Map(titles.map((row) => [String(row.id), row.title]));

  for (const artworkId of ids) {
    const { decision, trust, artworkBlocked, sold } = await wallExhibitDecision(artworkId);
    if (decision.allow) continue;
    await logPolicyDecision({
      gate: "canExhibit",
      subjectType: "artwork",
      subjectId: artworkId,
      actorId: opts.actorId,
      decision,
      inputs: { trust, artworkBlocked, sold, ...opts.context },
    });
    throw new PreconditionError(wallRefusal(titleOf.get(artworkId) ?? null, decision));
  }
}
