"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { eq, and, desc, inArray, isNull, ne, notExists } from "drizzle-orm";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { expireCatalog } from "@/lib/catalog-cache";
import { db } from "@/lib/db/index";
import {
  exhibitions,
  exhibitionArtworks,
  exhibitionTransitions,
  artworks,
  artworkBlocks,
  artistProfiles,
} from "@/lib/db/schema";
import { recordAudit } from "@/features/physical-wall/audit";
import { getActor, hasRole, NotAuthorisedError } from "@/features/physical-wall/authorize";
import {
  attempt,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";
import { canExhibit, type Decision } from "@/features/policy/engine";
import { logPolicyDecision } from "@/features/policy/log";
import { isArtworkBlocked, isArtworkOptedOut, loadTrustDimensions } from "@/features/policy/trust";
import { assertArtworkTransition, type ExhibitionStatus } from "@/features/artworks/state-machine";
import {
  canTransitionExhibition,
  EXHIBITION_STAGES,
  assertExhibitionTransition,
  type ExhibitionStage,
} from "@/features/exhibitions/lifecycle";

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) throw new PreconditionError("Sign in first.");
  return session.user.id;
}

const id = z.string({ error: "Which exhibition?" }).trim().min(1, "Which exhibition?").max(64);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31.");
const createSchema = z.object({
  title: z.string({ error: "Give the exhibition a title." }).trim().min(1, "Give the exhibition a title.").max(160),
  description: z.string().trim().max(4000).optional(),
  venue: z.string().trim().max(160).optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  /** Which gate this exhibition answers to (0079). Defaults to 'physical' so
   *  every existing caller keeps its current, gated behaviour. */
  kind: z.enum(["physical", "virtual"]).default("physical"),
});

function newId(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Buffer.from(bytes).toString("base64url")}`;
}

export async function getExhibitions() {
  return readSafely("getExhibitions", [], async () => {
    const userId = await getUserId();
    return db
      .select()
      .from(exhibitions)
      .where(eq(exhibitions.userId, userId))
      .orderBy(desc(exhibitions.createdAt));
  });
}

export async function createExhibition(raw: z.input<typeof createSchema>): Promise<Result<string>> {
  return attempt("createExhibition", async () => {
    const input = parseInput(createSchema, raw);
    if (input.startDate && input.endDate && input.endDate < input.startDate) {
      throw new PreconditionError("The end date is before the start date.");
    }
    const userId = await getUserId();
    const exhibitionId = newId("exh");
    await db.transaction(async (tx) => {
      await tx.insert(exhibitions).values({
        id: exhibitionId,
        userId,
        title: input.title,
        description: input.description ?? null,
        venue: input.venue ?? null,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        status: "draft",
        kind: input.kind,
      });
      // BE-3.08: an audit entry per transition, even the first one into draft.
      await tx.insert(exhibitionTransitions).values({
        exhibitionId,
        fromStatus: null,
        toStatus: "draft",
        actorId: userId,
      });
    });
    revalidatePath("/studio/exhibitions");
    return exhibitionId;
  });
}

/**
 * BE-3.07: moves the artwork's exhibition domain (one of its four orthogonal
 * status domains, 0047) to on_display. An illegal current state throws rather
 * than silently writing an inconsistent value.
 */
async function markOnDisplay(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], artworkId: string) {
  const [art] = await tx
    .select({ exhibitionStatus: artworks.exhibitionStatus })
    .from(artworks)
    .where(eq(artworks.id, artworkId));
  const current = (art?.exhibitionStatus ?? "not_exhibited") as ExhibitionStatus;
  if (current === "on_display") return;
  assertArtworkTransition("exhibition", current, "on_display");
  await tx
    .update(artworks)
    .set({ exhibitionStatus: "on_display", updatedAt: new Date() })
    .where(eq(artworks.id, artworkId));
}

export async function addArtworkToExhibition(exhibitionId: string, artworkId: string): Promise<Result> {
  return attempt("addArtworkToExhibition", async () => {
    const input = parseInput(z.object({ exhibitionId: id, artworkId: id }), { exhibitionId, artworkId });
    const userId = await getUserId();
    const [exh] = await db
      .select({ kind: exhibitions.kind })
      .from(exhibitions)
      .where(and(eq(exhibitions.id, input.exhibitionId), eq(exhibitions.userId, userId)));
    if (!exh) throw new PreconditionError("Exhibition not found");

    // Only your own works: a published exhibition shows them publicly.
    const [art] = await db
      .select({ id: artworks.id })
      .from(artworks)
      .where(and(eq(artworks.id, input.artworkId), eq(artworks.userId, userId)));
    if (!art) throw new PreconditionError("Artwork not found");
    if (await isArtworkBlocked(input.artworkId)) throw new PreconditionError("This artwork is blocked and cannot be exhibited.");
    if (await isArtworkOptedOut(input.artworkId)) throw new PreconditionError("This artwork is set to not be exhibited. Turn exhibitions back on for it first.");

    // Read before the transaction, so it never waits on a second pool
    // connection while holding the first.
    const trust = exh.kind === "virtual" ? null : await loadTrustDimensions(input.artworkId);

    const decision = await db.transaction(async (tx) => {
      // The row lock makes this wait for a publish in progress, so the status
      // read here is the one the new member lands in.
      const [{ status }] = await tx
        .select({ status: exhibitions.status })
        .from(exhibitions)
        .where(eq(exhibitions.id, input.exhibitionId))
        .for("share");
      // A draft is gated when it is published. Past that, a work joining a
      // physical show has to clear the same gate here (BE-3.03/BE-3.04).
      const gate = trust && status !== "draft" ? canExhibit({ trust, artworkBlocked: false }) : null;
      if (gate && !gate.allow) return gate;

      await tx
        .insert(exhibitionArtworks)
        .values({ exhibitionId: input.exhibitionId, artworkId: input.artworkId, displayOrder: 0 })
        .onConflictDoNothing();
      if (gate && status === "published") await markOnDisplay(tx, input.artworkId);
      return gate;
    });

    if (decision) {
      await logPolicyDecision({
        gate: "canExhibit",
        subjectType: "artwork",
        subjectId: input.artworkId,
        actorId: userId,
        decision,
        inputs: { trust, artworkBlocked: false },
      });
      if (!decision.allow) {
        throw new PreconditionError(
          `Artwork ${input.artworkId} is not eligible to exhibit: ${decision.reasons.join(", ")}.`
        );
      }
    }

    expireCatalog();
    revalidatePath("/studio/exhibitions");
    return null;
  });
}

/**
 * draft → published (BE-1.23). The owner, or an admin. After this,
 * getPublicExhibition(id) returns it.
 *
 * BE-2.18: only a complete exhibition goes public — a title, both dates (in
 * order) and at least one artwork. Checked on the row the update will change,
 * inside one transaction with the row locked, so the checks and the publish
 * see the same exhibition.
 */
export async function publishExhibition(
  exhibitionId: string
): Promise<Result<{ id: string; status: string }>> {
  return attempt("publishExhibition", async () => {
    const exhId = parseInput(id, exhibitionId);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const isAdmin = hasRole(actor, "admin");

    const row = await db.transaction(async (tx) => {
      const [exh] = await tx
        .select()
        .from(exhibitions)
        .where(
          isAdmin
            ? and(eq(exhibitions.id, exhId), eq(exhibitions.status, "draft"))
            : and(eq(exhibitions.id, exhId), eq(exhibitions.status, "draft"), eq(exhibitions.userId, actor.id))
        )
        .for("update");
      if (!exh) throw new PreconditionError("Exhibition not found, not yours, or not a draft.");

      const missing: string[] = [];
      if (!exh.title?.trim()) missing.push("a title");
      if (!exh.startDate || !exh.endDate) missing.push("start and end dates");
      const memberRows = await tx
        .select({ artworkId: exhibitionArtworks.artworkId })
        .from(exhibitionArtworks)
        .where(eq(exhibitionArtworks.exhibitionId, exh.id));
      if (memberRows.length === 0) missing.push("at least one artwork");
      if (missing.length) throw new PreconditionError(`Before publishing, add ${missing.join(", ")}.`);
      if (exh.endDate! < exh.startDate!) throw new PreconditionError("The end date is before the start date.");

      // BE-3.03/BE-3.04: every artwork going on public display must clear the
      // exhibition hard gate (artist identity, physical binding AND blockchain
      // anchor), read from the real trust dimensions (BE-3.05), never from a
      // collapsed status column.
      //
      // 0079: ONLY for a physical exhibition. A virtual one occupies no wall
      // slot — nothing ships, nothing is installed, no QR is bound — so Bible
      // rules 17-18 do not apply to it (§15/§53), and applying them anyway
      // would make the 3D building unusable for exactly the works it exists
      // to show. This mirrors the decision already taken on the other virtual
      // surface (`placeArtworkOnSlot` in features/wallos/virtual-wall), so
      // both virtual paths agree. Everything else below — dates, at least one
      // artwork, ownership, the state machine — still applies to both.
      // A staff block (0092) applies to virtual shows too.
      for (const { artworkId } of memberRows) {
        const artworkBlocked = await isArtworkBlocked(artworkId);
        if (await isArtworkOptedOut(artworkId)) {
          throw new PreconditionError(`Artwork ${artworkId} is set to not be exhibited. Turn exhibitions back on for it first.`);
        }
        if (exh.kind === "virtual") {
          if (artworkBlocked) throw new PreconditionError(`Artwork ${artworkId} is not eligible to exhibit: ARTWORK_BLOCKED.`);
          continue;
        }
        const trust = await loadTrustDimensions(artworkId);
        const decision = canExhibit({ trust, artworkBlocked });
        await logPolicyDecision({
          gate: "canExhibit",
          subjectType: "artwork",
          subjectId: artworkId,
          actorId: actor.id,
          decision,
          inputs: { trust, artworkBlocked },
        });
        if (!decision.allow) {
          throw new PreconditionError(
            `Artwork ${artworkId} is not eligible to exhibit: ${decision.reasons.join(", ")}.`
          );
        }

        // The exhibition domain moves alongside the exhibition going live.
        await markOnDisplay(tx, artworkId);
      }

      // BE-3.08: server-enforced lifecycle transition + an audit entry. The
      // select above already filters to status = 'draft', but asserting
      // through the real 15-stage graph (not just assuming the filter is
      // airtight) is what makes this the enforcement point, not a comment.
      assertExhibitionTransition(exh.status as ExhibitionStage, "published");

      const [row] = await tx
        .update(exhibitions)
        .set({ status: "published", updatedAt: new Date() })
        .where(eq(exhibitions.id, exh.id))
        .returning({ id: exhibitions.id, status: exhibitions.status, userId: exhibitions.userId });

      await tx.insert(exhibitionTransitions).values({
        exhibitionId: exh.id,
        fromStatus: exh.status,
        toStatus: "published",
        actorId: actor.id,
      });

      return row;
    });

    if (row.userId !== actor.id) {
      await recordAudit({ actor, action: "exhibition.published", subjectType: "exhibition", subjectId: row.id });
    }
    expireCatalog();
    revalidatePath("/studio/exhibitions");
    revalidatePath(`/exhibitions/${row.id}`);
    return { id: row.id, status: row.status };
  });
}

/**
 * published | paused -> ending -> ended. The owner, or an admin.
 *
 * Publishing moves each member artwork to exhibition_status 'on_display',
 * which takes it off sale until demand crosses its threshold (Bible §14/§42).
 * Before this action nothing ever moved it back, so a work shown once stayed
 * unsellable for good. Ending the show returns each work ('on_display' ->
 * 'returned', the artwork state machine's only exit), unless the same work is
 * still on display in another live physical exhibition. Both lifecycle moves
 * are written to the append-only exhibition_transitions log.
 */
export async function endExhibition(
  exhibitionId: string
): Promise<Result<{ id: string; status: string; returned: number }>> {
  return attempt("endExhibition", async () => {
    const exhId = parseInput(id, exhibitionId);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const isAdmin = hasRole(actor, "admin");

    const result = await db.transaction(async (tx) => {
      const live = inArray(exhibitions.status, ["published", "paused"]);
      const [exh] = await tx
        .select()
        .from(exhibitions)
        .where(
          isAdmin
            ? and(eq(exhibitions.id, exhId), live)
            : and(eq(exhibitions.id, exhId), live, eq(exhibitions.userId, actor.id))
        )
        .for("update");
      if (!exh) throw new PreconditionError("Exhibition not found, not yours, or not live.");

      const from = exh.status as ExhibitionStage;
      assertExhibitionTransition(from, "ending");
      assertExhibitionTransition("ending", "ended");

      const members = await tx
        .select({ artworkId: exhibitionArtworks.artworkId })
        .from(exhibitionArtworks)
        .where(eq(exhibitionArtworks.exhibitionId, exh.id));

      let returned = 0;
      for (const { artworkId } of members) {
        const [art] = await tx
          .select({ exhibitionStatus: artworks.exhibitionStatus })
          .from(artworks)
          .where(eq(artworks.id, artworkId))
          .for("update");
        if (art?.exhibitionStatus !== "on_display") continue;

        // Still hanging in another live physical show: leave it on display.
        const [other] = await tx
          .select({ id: exhibitions.id })
          .from(exhibitionArtworks)
          .innerJoin(exhibitions, eq(exhibitions.id, exhibitionArtworks.exhibitionId))
          .where(
            and(
              eq(exhibitionArtworks.artworkId, artworkId),
              ne(exhibitions.id, exh.id),
              eq(exhibitions.status, "published"),
              eq(exhibitions.kind, "physical")
            )
          )
          .limit(1);
        if (other) continue;

        assertArtworkTransition("exhibition", "on_display", "returned");
        await tx
          .update(artworks)
          .set({ exhibitionStatus: "returned", updatedAt: new Date() })
          .where(eq(artworks.id, artworkId));
        returned += 1;
      }

      const [row] = await tx
        .update(exhibitions)
        .set({ status: "ended", updatedAt: new Date() })
        .where(eq(exhibitions.id, exh.id))
        .returning({ id: exhibitions.id, status: exhibitions.status, userId: exhibitions.userId });

      await tx.insert(exhibitionTransitions).values([
        { exhibitionId: exh.id, fromStatus: from, toStatus: "ending", actorId: actor.id },
        { exhibitionId: exh.id, fromStatus: "ending", toStatus: "ended", actorId: actor.id },
      ]);

      return { ...row, returned };
    });

    if (result.userId !== actor.id) {
      await recordAudit({ actor, action: "exhibition.ended", subjectType: "exhibition", subjectId: result.id });
    }
    expireCatalog();
    revalidatePath("/studio/exhibitions");
    revalidatePath(`/exhibitions/${result.id}`);
    return { id: result.id, status: result.status, returned: result.returned };
  });
}

/**
 * FE-3.05/3.11: the real `canExhibit` decision for every artwork already
 * added to this exhibition, fetched from the server — never computed on the
 * client. The studio exhibitions page renders these through
 * `EligibilityNotice` so an artist sees exactly why an artwork isn't
 * exhibitable (binding missing, provenance missing) before they try to
 * publish, using the same gate `publishExhibition` itself enforces.
 */
export async function getExhibitionEligibility(
  exhibitionId: string
): Promise<Record<string, Decision>> {
  return readSafely("getExhibitionEligibility", {}, async () => {
    const exhId = parseInput(id, exhibitionId);
    const userId = await getUserId();
    const [exh] = await db
      .select({ id: exhibitions.id, kind: exhibitions.kind })
      .from(exhibitions)
      .where(and(eq(exhibitions.id, exhId), eq(exhibitions.userId, userId)));
    if (!exh) return {};

    // 0079: a virtual exhibition is not gated on binding + blockchain, so
    // reporting per-artwork `canExhibit` verdicts here would show the artist
    // blockers that `publishExhibition` will not actually enforce. Empty map
    // = nothing to warn about, which is the truth for a virtual show.
    if (exh.kind === "virtual") return {};

    const memberRows = await db
      .select({ artworkId: exhibitionArtworks.artworkId })
      .from(exhibitionArtworks)
      .where(eq(exhibitionArtworks.exhibitionId, exh.id));

    const entries = await Promise.all(
      memberRows.map(async ({ artworkId }) => {
        const [trust, artworkBlocked] = await Promise.all([loadTrustDimensions(artworkId), isArtworkBlocked(artworkId)]);
        return [artworkId, canExhibit({ trust, artworkBlocked })] as const;
      })
    );
    return Object.fromEntries(entries);
  });
}

/**
 * FE-3.10: the exhibition's current 15-stage lifecycle position and the
 * allowed next stages, read from the real transition graph
 * (`src/features/exhibitions/lifecycle.ts`) — the studio UI shows both
 * instead of guessing which moves are legal.
 */
export async function getExhibitionLifecycleState(
  exhibitionId: string
): Promise<{ stage: ExhibitionStage; allowedNext: ExhibitionStage[] } | null> {
  return readSafely("getExhibitionLifecycleState", null, async () => {
    const exhId = parseInput(id, exhibitionId);
    const userId = await getUserId();
    const [exh] = await db
      .select({ status: exhibitions.status })
      .from(exhibitions)
      .where(and(eq(exhibitions.id, exhId), eq(exhibitions.userId, userId)));
    if (!exh) return null;
    const stage = exh.status as ExhibitionStage;
    const allowedNext = EXHIBITION_STAGES.filter((next) => canTransitionExhibition(stage, next));
    return { stage, allowedNext };
  });
}

/**
 * Every published exhibition, newest first — the public index at
 * /exhibitions. Added because the marketplace-first header (docs/archive/plans/CHANGES-PLAN.md
 * §3) puts Exhibitions in the primary nav, and only /exhibitions/[id] existed,
 * so the nav item would have pointed at a 404.
 *
 * No session and no input: the same list for every visitor, which is what
 * lets the page serve it from the catalogue cache.
 */
export async function listPublicExhibitions() {
  return readSafely("listPublicExhibitions", [], async () =>
    db
      .select({
        id: exhibitions.id,
        title: exhibitions.title,
        description: exhibitions.description,
        venue: exhibitions.venue,
        startDate: exhibitions.startDate,
        endDate: exhibitions.endDate,
        artistName: artistProfiles.displayName,
      })
      .from(exhibitions)
      .innerJoin(artistProfiles, eq(exhibitions.userId, artistProfiles.userId))
      .where(and(eq(exhibitions.status, "published"), eq(artistProfiles.published, true)))
      .orderBy(desc(exhibitions.startDate), desc(exhibitions.id))
      .limit(200)
  );
}

export async function getPublicExhibition(exhibitionId: string) {
  return readSafely("getPublicExhibition", null, () => loadPublicExhibition(parseInput(id, exhibitionId)));
}

async function loadPublicExhibition(id: string) {
  const [exh] = await db
    .select()
    .from(exhibitions)
    .where(and(eq(exhibitions.id, id), eq(exhibitions.status, "published")));
  if (!exh) return null;

  const works = await db
    .select({
      id: artworks.id,
      title: artworks.title,
      imageUrl: artworks.imageUrl,
      medium: artworks.medium,
      year: artworks.year,
      displayOrder: exhibitionArtworks.displayOrder,
      // §A13: named only when the artist's own profile is published, so the
      // join is narrowed rather than filtered afterwards — same precedent as
      // the virtual wall's getVirtualBuilding.
      artistHandle: artistProfiles.handle,
      artistName: artistProfiles.displayName,
    })
    .from(exhibitionArtworks)
    .innerJoin(artworks, eq(exhibitionArtworks.artworkId, artworks.id))
    .leftJoin(
      artistProfiles,
      and(eq(artistProfiles.userId, artworks.userId), eq(artistProfiles.published, true))
    )
    .where(
      and(
        eq(exhibitionArtworks.exhibitionId, id),
        eq(artworks.isPublic, true),
        notExists(
          db
            .select({ id: artworkBlocks.id })
            .from(artworkBlocks)
            .where(and(eq(artworkBlocks.artworkId, artworks.id), isNull(artworkBlocks.liftedAt)))
        )
      )
    )
    .orderBy(exhibitionArtworks.displayOrder);

  const [artist] = await db
    .select({ name: artistProfiles.displayName })
    .from(artistProfiles)
    .where(eq(artistProfiles.userId, exh.userId));

  // Named fields, not the row: the owner's user id, slot id and internal status stay server-side.
  return {
    id: exh.id,
    title: exh.title,
    description: exh.description,
    venue: exh.venue,
    startDate: exh.startDate,
    endDate: exh.endDate,
    kind: exh.kind,
    artworks: works,
    artistName: artist?.name ?? "Unknown",
  };
}
