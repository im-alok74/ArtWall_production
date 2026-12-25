"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { expireCatalog } from "@/lib/catalog-cache";
import { db } from "@/lib/db/index";
import {
  artworks,
  buildings,
  exhibitionArtworks,
  exhibitions,
  exhibitionTransitions,
  floors,
  roomsZones,
  user,
  venues,
  walls,
  wallosSlots,
} from "@/lib/db/schema";
import { assertArtworkTransition, type ExhibitionStatus } from "@/features/artworks/state-machine";
import { assertExhibitionTransition, type ExhibitionStage } from "@/features/exhibitions/lifecycle";
import { recordAudit } from "@/features/physical-wall/audit";
import { getActor, NotAuthorisedError, requireAdminRole } from "@/features/physical-wall/authorize";
import {
  type ActionState,
  attempt,
  fail,
  formInput,
  ok,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";
import { canExhibit } from "@/features/policy/engine";
import { logPolicyDecision } from "@/features/policy/log";
import { isArtworkBlocked, isArtworkOptedOut, loadTrustDimensions } from "@/features/policy/trust";

/**
 * The exhibition review path (Bible §40-41): an artist or curator SUBMITS a
 * show, a curator admin REVIEWS it (approve, ask for changes, reject),
 * SCHEDULES it onto a WallOS slot (matching + venue approval), marks it
 * INSTALLING, then puts it LIVE. Every move goes through the 15-stage graph
 * in lifecycle.ts and is written to the append-only exhibition_transitions
 * log with the reviewer's note.
 *
 * This is the only route a physical (venue) show takes to go live:
 * publishExhibition's direct draft -> published shortcut refuses physical
 * shows and is for online (virtual) shows only.
 *
 * Reviewer role: curator_admin (super_admin passes every admin-role check).
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const REVIEW_ROLE = "curator_admin" as const;
const QUEUE_STAGES = ["submitted", "under_review", "approved", "scheduled", "installing", "review"] as const;
const exhibitionId = z.string({ error: "Which exhibition?" }).trim().min(1, "Which exhibition?").max(64);

async function move(tx: Tx, exhId: string, from: ExhibitionStage, to: ExhibitionStage, actorId: string, note?: string | null) {
  assertExhibitionTransition(from, to);
  await tx.update(exhibitions).set({ status: to, updatedAt: new Date() }).where(eq(exhibitions.id, exhId));
  await tx.insert(exhibitionTransitions).values({
    exhibitionId: exhId,
    fromStatus: from,
    toStatus: to,
    actorId,
    note: note || null,
  });
}

/** The artist-side gate (Bible §2): every work in a physical show must pass canExhibit. */
async function assertMembersEligible(exhId: string, kind: string, actorId: string, tx?: Tx) {
  const reader = tx ?? db;
  const members = await reader
    .select({ artworkId: exhibitionArtworks.artworkId })
    .from(exhibitionArtworks)
    .where(eq(exhibitionArtworks.exhibitionId, exhId));
  if (members.length === 0) throw new PreconditionError("Add at least one artwork first.");
  for (const { artworkId } of members) {
    // The artist opted this work out of exhibitions (same rule as direct publish).
    if (await isArtworkOptedOut(artworkId)) {
      throw new PreconditionError(`Artwork ${artworkId} is set to not be exhibited. Turn exhibitions back on for it first.`);
    }
    const artworkBlocked = await isArtworkBlocked(artworkId);
    if (kind === "virtual") {
      if (artworkBlocked) throw new PreconditionError(`Artwork ${artworkId} is not eligible to exhibit: ARTWORK_BLOCKED.`);
      continue;
    }
    const trust = await loadTrustDimensions(artworkId);
    const decision = canExhibit({ trust, artworkBlocked });
    await logPolicyDecision({
      gate: "canExhibit",
      subjectType: "artwork",
      subjectId: artworkId,
      actorId,
      decision,
      inputs: { trust, artworkBlocked },
    });
    if (!decision.allow) {
      throw new PreconditionError(`Artwork ${artworkId} is not eligible to exhibit: ${decision.reasons.join(", ")}.`);
    }
  }
  return members.map((m) => m.artworkId);
}

async function markOnDisplay(tx: Tx, artworkId: string) {
  const [art] = await tx.select({ s: artworks.exhibitionStatus }).from(artworks).where(eq(artworks.id, artworkId));
  const current = (art?.s ?? "not_exhibited") as ExhibitionStatus;
  if (current === "on_display") return;
  assertArtworkTransition("exhibition", current, "on_display");
  await tx.update(artworks).set({ exhibitionStatus: "on_display", updatedAt: new Date() }).where(eq(artworks.id, artworkId));
}

function refresh(exhId: string) {
  expireCatalog();
  revalidatePath("/studio/exhibitions");
  revalidatePath("/physical-wall/admin/exhibitions");
  revalidatePath(`/exhibitions/${exhId}`);
}

// ── Owner ──────────────────────────────────────────────────────────────────

/**
 * draft (or changes_requested) -> submitted. Owner only. Same completeness
 * checks as publishing (title, both dates in order, at least one work), and a
 * physical show's works must already pass the exhibition gate: the Bible puts
 * eligibility before matching (§41 REQUESTED -> ELIGIBILITY_APPROVED).
 */
export async function submitExhibitionForReview(id: string): Promise<Result<{ id: string; status: "submitted" }>> {
  return attempt("submitExhibitionForReview", async () => {
    const exhId = parseInput(exhibitionId, id);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");

    await db.transaction(async (tx) => {
      const [exh] = await tx
        .select()
        .from(exhibitions)
        .where(
          and(
            eq(exhibitions.id, exhId),
            eq(exhibitions.userId, actor.id),
            inArray(exhibitions.status, ["draft", "changes_requested"])
          )
        )
        .for("update");
      if (!exh) throw new PreconditionError("Exhibition not found, not yours, or already submitted.");

      const missing: string[] = [];
      if (!exh.title?.trim()) missing.push("a title");
      if (!exh.startDate || !exh.endDate) missing.push("start and end dates");
      if (missing.length) throw new PreconditionError(`Before submitting, add ${missing.join(", ")}.`);
      if (exh.endDate! < exh.startDate!) throw new PreconditionError("The end date is before the start date.");
      await assertMembersEligible(exh.id, exh.kind, actor.id, tx);

      let from = exh.status as ExhibitionStage;
      if (from === "changes_requested") {
        await move(tx, exh.id, "changes_requested", "draft", actor.id, "Revised by the submitter");
        from = "draft";
      }
      await move(tx, exh.id, from, "submitted", actor.id);
    });
    refresh(exhId);
    return { id: exhId, status: "submitted" as const };
  });
}

/** submitted -> withdrawn, by the owner, before review starts. */
export async function withdrawExhibition(id: string): Promise<Result<null>> {
  return attempt("withdrawExhibition", async () => {
    const exhId = parseInput(exhibitionId, id);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    await db.transaction(async (tx) => {
      const [exh] = await tx
        .select({ status: exhibitions.status })
        .from(exhibitions)
        .where(and(eq(exhibitions.id, exhId), eq(exhibitions.userId, actor.id), eq(exhibitions.status, "submitted")))
        .for("update");
      if (!exh) throw new PreconditionError("Only a submitted show that is not yet in review can be withdrawn.");
      await move(tx, exhId, "submitted", "withdrawn", actor.id);
    });
    refresh(exhId);
    return null;
  });
}

/**
 * paused -> review (Bible §136: "Both restored -> REVIEW -> ACTIVE"). The
 * owner asks for a paused show to go live again once whatever paused it (a
 * tag unbound, a failed chain record, a block) is fixed. Every work must pass
 * the exhibition gate again right now, so a show whose binding or chain proof
 * is still broken cannot even reach the queue. A curator admin then approves
 * it from the review queue (review -> published).
 */
export async function requestExhibitionResume(id: string): Promise<Result<{ id: string; status: "review" }>> {
  return attempt("requestExhibitionResume", async () => {
    const exhId = parseInput(exhibitionId, id);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");

    await db.transaction(async (tx) => {
      const [exh] = await tx
        .select({ id: exhibitions.id, kind: exhibitions.kind })
        .from(exhibitions)
        .where(and(eq(exhibitions.id, exhId), eq(exhibitions.userId, actor.id), eq(exhibitions.status, "paused")))
        .for("update");
      if (!exh) throw new PreconditionError("Exhibition not found, not yours, or not paused.");
      await assertMembersEligible(exh.id, exh.kind, actor.id, tx);
      await move(tx, exh.id, "paused", "review", actor.id, "Owner asked to go live again");
    });
    refresh(exhId);
    return { id: exhId, status: "review" as const };
  });
}

/** The latest reviewer note on the owner's own show, for the studio card. */
export async function getMyExhibitionReviewNotes(): Promise<Record<string, string>> {
  return readSafely("getMyExhibitionReviewNotes", {}, async () => {
    const actor = await getActor();
    if (!actor) return {};
    const rows = await db
      .select({ id: exhibitions.id, note: exhibitionTransitions.note, at: exhibitionTransitions.transitionedAt })
      .from(exhibitionTransitions)
      .innerJoin(exhibitions, eq(exhibitions.id, exhibitionTransitions.exhibitionId))
      .where(eq(exhibitions.userId, actor.id))
      .orderBy(asc(exhibitionTransitions.transitionedAt));
    const out: Record<string, string> = {};
    for (const r of rows) if (r.note) out[r.id] = r.note;
    return out;
  });
}

// ── Reviewer ───────────────────────────────────────────────────────────────

export type ReviewQueueItem = {
  id: string;
  title: string;
  kind: string;
  status: string;
  venue: string | null;
  startDate: string | null;
  endDate: string | null;
  ownerName: string | null;
  ownerEmail: string;
  wallSlotId: string | null;
  artworks: { id: string; title: string }[];
};

export async function listExhibitionReviewQueue(): Promise<ReviewQueueItem[]> {
  return readSafely("listExhibitionReviewQueue", [], async () => {
    await requireAdminRole(REVIEW_ROLE);
    const rows = await db
      .select({
        id: exhibitions.id,
        title: exhibitions.title,
        kind: exhibitions.kind,
        status: exhibitions.status,
        venue: exhibitions.venue,
        startDate: exhibitions.startDate,
        endDate: exhibitions.endDate,
        wallSlotId: exhibitions.wallSlotId,
        ownerName: user.name,
        ownerEmail: user.email,
      })
      .from(exhibitions)
      .innerJoin(user, eq(user.id, exhibitions.userId))
      .where(inArray(exhibitions.status, [...QUEUE_STAGES]))
      .orderBy(asc(exhibitions.updatedAt));
    if (rows.length === 0) return [];
    const members = await db
      .select({ exhibitionId: exhibitionArtworks.exhibitionId, id: artworks.id, title: artworks.title })
      .from(exhibitionArtworks)
      .innerJoin(artworks, eq(artworks.id, exhibitionArtworks.artworkId))
      .where(inArray(exhibitionArtworks.exhibitionId, rows.map((r) => r.id)));
    return rows.map((r) => ({
      ...r,
      startDate: r.startDate ? String(r.startDate) : null,
      endDate: r.endDate ? String(r.endDate) : null,
      artworks: members.filter((m) => m.exhibitionId === r.id).map(({ id, title }) => ({ id, title })),
    }));
  });
}

export type SlotOption = { id: string; label: string; status: string };

/** Every WallOS slot, labelled by its place in the hierarchy, for matching. */
export async function listSlotOptions(): Promise<SlotOption[]> {
  return readSafely("listSlotOptions", [], async () => {
    await requireAdminRole(REVIEW_ROLE);
    const rows = await db
      .select({
        id: wallosSlots.id,
        slot: wallosSlots.label,
        status: wallosSlots.status,
        wall: walls.name,
        room: roomsZones.name,
        floor: floors.name,
        building: buildings.name,
        venue: venues.name,
      })
      .from(wallosSlots)
      .innerJoin(walls, eq(walls.id, wallosSlots.wallId))
      .innerJoin(roomsZones, eq(roomsZones.id, walls.roomZoneId))
      .innerJoin(floors, eq(floors.id, roomsZones.floorId))
      .innerJoin(buildings, eq(buildings.id, floors.buildingId))
      .innerJoin(venues, eq(venues.id, buildings.venueId))
      .orderBy(asc(venues.name), asc(walls.name), asc(wallosSlots.label));
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      label: `${r.venue} · ${r.building} · ${r.floor} · ${r.room} · ${r.wall} · ${r.slot}${r.status === "active" ? "" : ` (${r.status})`}`,
    }));
  });
}

const reviewSchema = z.object({
  exhibitionId,
  verdict: z.enum(["approve", "changes", "reject"], { error: "Approve, ask for changes, or reject." }),
  note: z.string().trim().max(1000).default(""),
});

/** submitted|under_review -> approved | changes_requested | rejected. */
export async function reviewExhibitionForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requireAdminRole(REVIEW_ROLE);
    const { exhibitionId: exhId, verdict, note } = formInput(reviewSchema, formData);
    if (verdict !== "approve" && !note) return fail("Say what needs to change, so the artist knows.");
    const to: ExhibitionStage = verdict === "approve" ? "approved" : verdict === "changes" ? "changes_requested" : "rejected";

    await db.transaction(async (tx) => {
      const [exh] = await tx
        .select({ status: exhibitions.status })
        .from(exhibitions)
        .where(and(eq(exhibitions.id, exhId), inArray(exhibitions.status, ["submitted", "under_review"])))
        .for("update");
      if (!exh) throw new PreconditionError("That exhibition is not waiting for review.");
      if (exh.status === "submitted") await move(tx, exhId, "submitted", "under_review", actor.id);
      await move(tx, exhId, "under_review", to, actor.id, note);
    });
    await recordAudit({ actor, action: `exhibition.review.${to}`, subjectType: "exhibition", subjectId: exhId, after: { note: note || null } });
    refresh(exhId);
    return ok(to === "approved" ? "Approved." : to === "changes_requested" ? "Sent back for changes." : "Rejected.");
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

const advanceSchema = z.object({
  exhibitionId,
  to: z.enum(["scheduled", "installing", "published"]),
  slotId: z.string().trim().max(64).optional(),
});

/**
 * approved -> scheduled (a physical show is matched to a WallOS slot here:
 * Rule 23, the artwork-to-slot mapping lives on the exhibition) ->
 * installing -> published, and review -> published for a paused show the
 * owner asked to resume (§136). Going live re-checks every work against the gate,
 * because binding or provenance can change between review and install
 * (§136), and moves the works to on_display. The partial unique index from
 * 0094 refuses a second live show on the same slot (Invariant 1).
 */
export async function advanceExhibitionForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requireAdminRole(REVIEW_ROLE);
    const { exhibitionId: exhId, to, slotId } = formInput(advanceSchema, formData);
    const from: Record<typeof to, ExhibitionStage[]> = {
      scheduled: ["approved"],
      installing: ["scheduled"],
      published: ["installing", "review"],
    };

    await db.transaction(async (tx) => {
      const [exh] = await tx
        .select()
        .from(exhibitions)
        .where(and(eq(exhibitions.id, exhId), inArray(exhibitions.status, from[to])))
        .for("update");
      if (!exh) throw new PreconditionError(`That exhibition is not ${from[to].join(" or ")}.`);

      if (to === "scheduled" && exh.kind === "physical") {
        if (!slotId) throw new PreconditionError("Choose the wall slot this show goes on.");
        const [slot] = await tx.select({ id: wallosSlots.id, status: wallosSlots.status }).from(wallosSlots).where(eq(wallosSlots.id, slotId));
        if (!slot) throw new PreconditionError("That wall slot no longer exists.");
        // Invariant 15 (0120): the trigger refuses it anyway; this says why.
        if (slot.status !== "active") throw new PreconditionError(`That wall slot is ${slot.status} and cannot take a show.`);
        await tx.update(exhibitions).set({ wallSlotId: slotId }).where(eq(exhibitions.id, exhId));
      }
      if (to === "installing" && exh.kind === "physical" && !exh.wallSlotId) {
        throw new PreconditionError("Schedule it onto a wall slot first.");
      }
      if (to === "published") {
        const memberIds = await assertMembersEligible(exh.id, exh.kind, actor.id, tx);
        if (exh.kind === "physical") for (const artworkId of memberIds) await markOnDisplay(tx, artworkId);
      }
      const current = exh.status as ExhibitionStage;
      await move(
        tx,
        exhId,
        current,
        to,
        actor.id,
        to === "scheduled" && slotId ? `Slot ${slotId}` : current === "review" ? "Approved to go live again" : null
      );
    });
    await recordAudit({ actor, action: `exhibition.${to}`, subjectType: "exhibition", subjectId: exhId, after: { slotId: slotId ?? null } });
    refresh(exhId);
    return ok(to === "scheduled" ? "Scheduled." : to === "installing" ? "Marked as installing." : "Live now.");
  } catch (error) {
    const text = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : "";
    if (/exhibitions_one_live_per_slot/.test(text)) {
      return fail("Another show is already installing or live on that slot.");
    }
    if (/SLOT_NOT_ACTIVE/.test(text)) {
      return fail("That wall slot is paused or decommissioned and cannot take a show.");
    }
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}
