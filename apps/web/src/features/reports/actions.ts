"use server";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db/index";
import { artistProfiles, artworks, contentReports, exhibitions } from "@/lib/db/schema";
import { getSessionUser } from "@/lib/session";
import { enforcePolicy } from "@/features/orders/rate-limit";
import { notBlocked } from "@/features/marketplace/not-blocked";
import { attempt, newId, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";

/**
 * A signed-in visitor reports an artwork, exhibition or profile (first slice:
 * stored only; no queue, triage or automatic action yet).
 *
 * The reporter's identity is written to the row and never read back by any
 * public query. Anonymous reporting (with a captcha) is not in this slice.
 */

const id = z.string().trim().min(1).max(64);
const reportSchema = z.object({
  subjectType: z.enum(["artwork", "exhibition", "profile"]),
  subjectId: id,
  reason: z.enum(["stolen_copied", "offensive", "misleading", "impersonation", "spam", "ip_violation", "other"]),
  note: z.string().trim().max(1000, "Keep the note under 1000 characters.").optional(),
});

/**
 * The owner of a subject that is public right now, or null when it is not
 * (unknown, private, blocked, draft or unpublished). The owner id never leaves
 * this module; it is only compared with the reporter's own id.
 */
async function publicSubjectOwner(type: "artwork" | "exhibition" | "profile", subjectId: string): Promise<string | null> {
  if (type === "artwork") {
    const [row] = await db
      .select({ ownerId: artworks.userId })
      .from(artworks)
      .where(and(eq(artworks.id, subjectId), eq(artworks.isPublic, true), notBlocked))
      .limit(1);
    return row?.ownerId ?? null;
  }
  if (type === "exhibition") {
    const [row] = await db
      .select({ ownerId: exhibitions.userId })
      .from(exhibitions)
      .where(and(eq(exhibitions.id, subjectId), eq(exhibitions.status, "published")))
      .limit(1);
    return row?.ownerId ?? null;
  }
  const [row] = await db
    .select({ ownerId: artistProfiles.userId })
    .from(artistProfiles)
    .where(and(eq(artistProfiles.handle, subjectId), eq(artistProfiles.published, true)))
    .limit(1);
  return row?.ownerId ?? null;
}

export async function submitReport(input: z.input<typeof reportSchema>): Promise<Result<{ reportId: string }>> {
  return attempt("submitReport", async () => {
    const data = parseInput(reportSchema, input);
    const actor = await getSessionUser();
    if (!actor) throw new PreconditionError("Sign in to report something.");
    await enforcePolicy("report", actor.id);

    const ownerId = await publicSubjectOwner(data.subjectType, data.subjectId);
    if (!ownerId) throw new PreconditionError("That is not available to report.");
    // §A9: a report is about someone else's content. The button is hidden on
    // your own profile; this refuses it everywhere, whatever the client sends.
    if (ownerId === actor.id) throw new PreconditionError("You cannot report your own work or profile.");

    const reportId = newId("rpt");
    const inserted = await db
      .insert(contentReports)
      .values({
        id: reportId,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        reporterUserId: actor.id,
        reason: data.reason,
        note: data.note || null,
      })
      .onConflictDoNothing()
      .returning({ id: contentReports.id });
    if (inserted.length === 0) throw new PreconditionError("You have already reported this. We are looking at it.");
    return { reportId };
  });
}
