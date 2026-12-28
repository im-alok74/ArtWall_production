"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { randomUUID } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { expireCatalog } from "@/lib/catalog-cache";
import { isOwnAsset } from "@/lib/cloudinary";
import { db } from "@/lib/db/index";
import { artworkDeclarations, artworks, orderItems, provenanceEvents } from "@/lib/db/schema";
import { ARTWORK_CATEGORIES } from "@/features/marketplace/categories";
import { toPaise } from "@/features/physical-wall/money";
import { ARTWORK_PRICE_RANGE_MESSAGE, artworkPriceRangeMessage, isArtworkPriceInRange } from "@/features/artworks/price-bounds";
import { canPublishArtwork } from "@/features/policy/engine";
import { logPolicyDecision } from "@/features/policy/log";
import { DECLARATION_VERSION } from "@/features/artworks/declaration";
import {
  ARTIST_AVAILABILITY,
  assertArtworkTransition,
  commerceForAvailability,
  IllegalArtworkTransitionError,
  type ArtistAvailability,
  type CommerceStatus,
  type LifecycleStatus,
} from "@/features/artworks/state-machine";
import { formFail, formInvalid, type FormFailure, type FormResult } from "@/lib/form-result";

/**
 * BE-3.03: gate every path that sets an artwork public. `canPublishArtwork`
 * only needs the two facts it was built for (title, image) — no DB read
 * inside the gate itself, per the PolicyEngine's calling convention
 * (docs/architecture/policy-engine.md). Unpublishing (isPublic -> false) is never gated;
 * there is no reason to block an artist from taking their own work down.
 */
async function assertCanPublish(
  artworkId: string,
  facts: { hasTitle: boolean; hasImage: boolean },
  actorId: string | null
) {
  const decision = canPublishArtwork(facts);
  await logPolicyDecision({
    gate: "canPublishArtwork",
    subjectType: "artwork",
    subjectId: artworkId,
    actorId,
    decision,
    inputs: facts,
  });
  if (!decision.allow) {
    throw new Error(`Not eligible to publish: ${decision.reasons.join(", ")}`);
  }
}

const DECLARATION_REQUIRED = "Please confirm the declaration to publish this work.";
const AVAILABILITY_BLOCKED = "This work was taken off the market, so put it back on sale before marking it sold.";

/** Bible §18: the commerce domain that goes with the availability the artist picked, or null if its graph refuses the move. */
function commerceFor(current: string, availability: (typeof ARTIST_AVAILABILITY)[number]): CommerceStatus | null {
  try {
    return commerceForAvailability(current, availability);
  } catch (error) {
    if (error instanceof IllegalArtworkTransitionError) return null;
    throw error;
  }
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Record that the artist accepted the current declaration; once per artwork and version. */
async function recordDeclaration(tx: Tx, artworkId: string, userId: string) {
  await tx
    .insert(artworkDeclarations)
    .values({ id: randomUUID(), artworkId, userId, version: DECLARATION_VERSION })
    .onConflictDoNothing();
}

/** The first publish of a work opens its provenance timeline; republishing adds nothing (unique index, 0100). */
async function recordGenesis(tx: Tx, artworkId: string, userId: string) {
  await tx
    .insert(provenanceEvents)
    .values({ id: `prov_${randomUUID()}`, artworkId, eventType: "created", actorId: userId, label: "Published on ArtWall" })
    .onConflictDoNothing();
}

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) throw new Error("Unauthorized");
  return session.user.id;
}
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || null);
/** A whole number in range typed as text or number; blank is "not given" (null). */
function optionalInt(label: string, min: number, max: number) {
  return z
    .union([z.string(), z.number()])
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || String(value).trim() === "") return null;
      const n = Number(value);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: "custom", message: `${label} must be a whole number from ${min} to ${max}.` });
        return z.NEVER;
      }
      return n;
    });
}

const artworkSchema = z.object({
  title: z.string().trim().min(1).max(160),
  year: z.coerce.number().int().min(1000).max(3000).optional(),
  medium: optionalText(120),
  description: optionalText(1800),
  dimensions: z
    .string()
    .trim()
    .max(100)
    .regex(/\d/, "Include a number, e.g. 91 x 122 cm.")
    .optional()
    .or(z.literal(""))
    .transform((value) => value || null),
  imageUrl: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || null)
    .pipe(z.string().url().nullable()),
  imagePublicId: optionalText(500),
  weightGrams: optionalInt("Weight", 1, 1_000_000),
  condition: z
    .union([z.enum(["new", "excellent", "good", "fair"]), z.literal("")])
    .optional()
    .transform((value) => value || null),
  editionSize: optionalInt("Edition size", 1, 100_000),
  editionNumber: optionalInt("Edition number", 1, 100_000),
  isSigned: z.boolean().optional(),
  exhibitionOptIn: z.boolean().optional(),
  isPublic: z.boolean().default(true),
  /** Required to publish a work that is not public yet. */
  declarationAccepted: z.boolean().optional(),
  status: z.enum(ARTIST_AVAILABILITY).default("available"),
  category: z
    .union([z.enum(ARTWORK_CATEGORIES), z.literal("")])
    .optional()
    .transform((value) => value || null),
  /**
   * Rupees as typed -> integer paise. Blank = price on request (null). Bible
   * §A4: ₹500 to ₹50,00,000. Only the outer bounds are checked here (₹1 is the
   * lowest any work can go, and only an admin test listing may, 0139); the
   * floor that applies to this work is checked by the action, which knows
   * whether the work is flagged. Nothing in this schema can set that flag.
   */
  price: z
    .union([z.string(), z.number()])
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || String(value).trim() === "") return null;
      const paise = toPaise(value);
      if (paise === null || !isArtworkPriceInRange(paise, true)) {
        ctx.addIssue({ code: "custom", message: ARTWORK_PRICE_RANGE_MESSAGE });
        return z.NEVER;
      }
      return paise;
    }),
}).refine((v) => v.editionNumber === null || v.editionNumber === undefined || (v.editionSize != null && v.editionNumber <= v.editionSize), {
  path: ["editionNumber"],
  message: "The edition number needs an edition size and cannot be above it.",
});
export async function getArtworks() {
  const userId = await getUserId();
  return db
    .select()
    .from(artworks)
    .where(eq(artworks.userId, userId))
    .orderBy(desc(artworks.createdAt));
}
export async function createArtwork(input: unknown): Promise<FormResult> {
  const userId = await getUserId();
  const parsed = artworkSchema.safeParse(input);
  if (!parsed.success) return formInvalid(parsed.error);
  const { price, declarationAccepted, ...data } = parsed.data;
  // A new work is never a test listing, so the normal ₹500 floor applies.
  if (price !== null && !isArtworkPriceInRange(price)) return formFail(ARTWORK_PRICE_RANGE_MESSAGE, "price");
  if (data.imageUrl && !isOwnAsset(data.imageUrl, "artwall/artwork")) {
    return formFail(
      "That artwork image could not be verified. Please upload it again.",
      "imageUrl"
    );
  }
  const artworkId = randomUUID();
  // A new work starts unlisted; one entered as already sold (offline) is sold in the commerce domain too.
  const commerceStatus = commerceFor("unlisted", data.status);
  if (!commerceStatus) return formFail(AVAILABILITY_BLOCKED, "status");
  let lifecycleStatus: LifecycleStatus = "draft";
  if (data.isPublic) {
    await assertCanPublish(
      artworkId,
      { hasTitle: data.title.trim().length > 0, hasImage: Boolean(data.imageUrl) },
      userId
    );
    if (!declarationAccepted) return formFail(DECLARATION_REQUIRED, "declarationAccepted");
    assertArtworkTransition("lifecycle", "draft", "published");
    lifecycleStatus = "published";
  }
  await db.transaction(async (tx) => {
    await tx.insert(artworks).values({ id: artworkId, userId, ...data, pricePaise: price, lifecycleStatus, commerceStatus });
    if (data.isPublic) {
      await recordDeclaration(tx, artworkId, userId);
      await recordGenesis(tx, artworkId, userId);
    }
  });
  expireCatalog();
  revalidatePath("/studio");
  revalidatePath("/studio/artworks");
  return { ok: true };
}
/** True while an order holds this work, or ever has when `ever`. Pass `tx` to read inside a transaction. */
async function hasOrder(artworkId: string, ever: boolean, tx?: Tx) {
  const reader = tx ?? db;
  const rows = await reader
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(
      ever
        ? eq(orderItems.artworkId, artworkId)
        : and(eq(orderItems.artworkId, artworkId), eq(orderItems.active, true))
    )
    .limit(1);
  return rows.length > 0;
}

type AvailabilityWrite = { status?: ArtistAvailability; commerceStatus?: CommerceStatus };

/**
 * The availability columns an edit writes, given the work's status as `row`
 * has it, or the reason the edit is refused.
 *
 * While an order holds the work (a pending checkout, or a platform sale that
 * was not refunded), checkout owns its availability and its commerce status.
 * Bible §18: otherwise commerce_status follows a hand-set availability in the
 * same write. An edit that leaves availability alone writes neither column, so
 * it cannot put back a value a checkout changed in the meantime.
 */
async function availabilityWrite(
  id: string,
  row: { status: string; commerceStatus: string },
  status: ArtistAvailability,
  tx?: Tx
): Promise<{ refused: FormFailure } | { set: AvailabilityWrite }> {
  if (status === row.status) return { set: {} };
  if (await hasOrder(id, false, tx)) {
    return { refused: formFail("An order is holding this work, so its availability can't be changed.", "status") };
  }
  const commerceStatus = commerceFor(row.commerceStatus, status);
  if (!commerceStatus) return { refused: formFail(AVAILABILITY_BLOCKED, "status") };
  return { set: { status, commerceStatus } };
}

export async function updateArtwork(id: string, input: unknown): Promise<FormResult> {
  const userId = await getUserId();
  const parsed = artworkSchema.safeParse(input);
  if (!parsed.success) return formInvalid(parsed.error);
  const { price, declarationAccepted, ...data } = parsed.data;
  const mine = and(eq(artworks.id, id), eq(artworks.userId, userId));
  const [current] = await db.select().from(artworks).where(mine);
  if (!current) return formFail("We couldn't find that artwork.");
  // 0139: the floor drops to ₹1 only while an admin has this flagged as a test
  // listing. The artist can price within it but can never set or clear it.
  if (price !== null && !isArtworkPriceInRange(price, current.isTestListing)) {
    return formFail(artworkPriceRangeMessage(current.isTestListing), "price");
  }

  // No new upload keeps the image already on the record.
  const imageUrl = data.imageUrl ?? current.imageUrl;
  const imagePublicId = data.imageUrl ? data.imagePublicId : current.imagePublicId;
  if (data.imageUrl && data.imageUrl !== current.imageUrl && !isOwnAsset(data.imageUrl, "artwall/artwork")) {
    return formFail("That artwork image could not be verified. Please upload it again.", "imageUrl");
  }
  // A first look without the lock, so a refusal comes back before the publish
  // checks below, as it always has. The answer that counts is the second one,
  // taken under the row lock just before the write.
  const { status, ...fields } = data;
  const early = await availabilityWrite(id, current, status);
  if ("refused" in early) return early.refused;

  const currentLifecycle = current.lifecycleStatus as LifecycleStatus;
  let lifecycleStatus = currentLifecycle;
  if (data.isPublic !== current.isPublic) {
    lifecycleStatus = data.isPublic ? "published" : "draft";
    if (lifecycleStatus !== currentLifecycle) {
      assertArtworkTransition("lifecycle", currentLifecycle, lifecycleStatus);
    }
  }
  if (data.isPublic) {
    await assertCanPublish(id, { hasTitle: data.title.length > 0, hasImage: Boolean(imageUrl) }, userId);
  }
  // Newly public: the declaration is part of publishing. Editing an already-public work needs none.
  const publishing = data.isPublic && !current.isPublic;
  if (publishing && !declarationAccepted) return formFail(DECLARATION_REQUIRED, "declarationAccepted");

  const outcome = await db.transaction(async (tx): Promise<FormResult> => {
    // The row lock checkout takes (`for update of a`) before it reserves a
    // work, and that settlement waits on before it marks one sold. Holding it
    // across the hold check and the write means a checkout cannot reserve the
    // work in between, and this edit cannot overwrite a reservation or a sale
    // that committed after the first look. Only this one row is locked, so it
    // cannot deadlock with checkout's ordered multi-row lock.
    const [locked] = await tx
      .select({ status: artworks.status, commerceStatus: artworks.commerceStatus, isTestListing: artworks.isTestListing })
      .from(artworks)
      .where(mine)
      .for("update");
    if (!locked) return formFail("We couldn't find that artwork.");
    // An admin may have cleared the flag since the first look.
    if (price !== null && !isArtworkPriceInRange(price, locked.isTestListing)) {
      return formFail(artworkPriceRangeMessage(locked.isTestListing), "price");
    }
    const availability = await availabilityWrite(id, locked, status, tx);
    if ("refused" in availability) return availability.refused;
    await tx
      .update(artworks)
      .set({ ...fields, ...availability.set, imageUrl, imagePublicId, pricePaise: price, lifecycleStatus, updatedAt: new Date() })
      .where(mine);
    if (publishing) {
      await recordDeclaration(tx, id, userId);
      await recordGenesis(tx, id, userId);
    }
    return { ok: true };
  });
  if (!outcome.ok) return outcome;
  expireCatalog();
  revalidatePath("/studio");
  revalidatePath("/studio/artworks");
  revalidatePath(`/artwork/${id}`);
  return { ok: true };
}
export async function setArtworkPublic(id: string, isPublic: boolean, declarationAccepted = false) {
  const userId = await getUserId();
  const [current] = await db
    .select({
      title: artworks.title,
      imageUrl: artworks.imageUrl,
      lifecycleStatus: artworks.lifecycleStatus,
      isPublic: artworks.isPublic,
    })
    .from(artworks)
    .where(and(eq(artworks.id, id), eq(artworks.userId, userId)));
  if (!current) throw new Error("Artwork not found");

  // BE-3.07: lifecycle is one of the four orthogonal domains (0047) — the
  // existing `isPublic` boolean this action has always written stays
  // untouched (no caller of setArtworkPublic changes), but every transition
  // it causes also goes through the lifecycle state machine so an illegal
  // move (e.g. archived -> published without going through draft) is caught
  // server-side rather than silently written.
  const currentLifecycle = current.lifecycleStatus as LifecycleStatus;
  const nextLifecycle: LifecycleStatus = isPublic ? "published" : "draft";
  if (nextLifecycle !== currentLifecycle) {
    assertArtworkTransition("lifecycle", currentLifecycle, nextLifecycle);
  }
  if (isPublic) {
    await assertCanPublish(
      id,
      { hasTitle: Boolean(current.title?.trim()), hasImage: Boolean(current.imageUrl) },
      userId
    );
  }
  const publishing = isPublic && !current.isPublic;
  if (publishing && !declarationAccepted) throw new Error(DECLARATION_REQUIRED);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(artworks)
      .set({ isPublic: Boolean(isPublic), lifecycleStatus: nextLifecycle, updatedAt: new Date() })
      .where(and(eq(artworks.id, id), eq(artworks.userId, userId)))
      .returning({ id: artworks.id, isPublic: artworks.isPublic });
    if (!updated) throw new Error("Artwork not found");
    if (publishing) {
      await recordDeclaration(tx, id, userId);
      await recordGenesis(tx, id, userId);
    }
    return updated;
  });
  expireCatalog();
  revalidatePath("/studio/artworks");
  revalidatePath("/studio/tags");
  revalidatePath(`/artwork/${id}`);
  return row;
}
export async function deleteArtwork(id: string): Promise<FormResult> {
  const userId = await getUserId();
  const mine = and(eq(artworks.id, id), eq(artworks.userId, userId));
  const [current] = await db.select({ id: artworks.id }).from(artworks).where(mine);
  if (!current) return formFail("We couldn't find that artwork.");
  const kept = "This work has records (an order, certificate, edition or tag) that must be kept. Make it private instead.";
  // Order lines would only be unlinked, not refused, by the database.
  if (await hasOrder(id, true)) return formFail(kept);
  try {
    await db.delete(artworks).where(mine);
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } });
    // 23001 / 23503: a restrict or foreign-key constraint.
    if (["23001", "23503"].includes(code.cause?.code ?? code.code ?? "")) return formFail(kept);
    throw error;
  }
  expireCatalog();
  revalidatePath("/studio");
  revalidatePath("/studio/artworks");
  return { ok: true };
}

/**
 * Archive a work (Bible §19: the Control Center's Archive action). An
 * archived work is off the public site and out of the marketplace, but every
 * record it has (certificate, tag, provenance, editions) is kept, which is
 * why this exists beside delete. Refused while an order holds the work.
 */
export async function archiveArtwork(id: string): Promise<FormResult> {
  const userId = await getUserId();
  const mine = and(eq(artworks.id, id), eq(artworks.userId, userId));
  const [current] = await db.select({ lifecycleStatus: artworks.lifecycleStatus }).from(artworks).where(mine);
  if (!current) return formFail("We couldn't find that artwork.");
  if (current.lifecycleStatus === "archived") return { ok: true };
  if (await hasOrder(id, false)) return formFail("An order is holding this work, so it can't be archived yet.");
  assertArtworkTransition("lifecycle", current.lifecycleStatus as LifecycleStatus, "archived");
  await db.update(artworks).set({ lifecycleStatus: "archived", isPublic: false, updatedAt: new Date() }).where(mine);
  expireCatalog();
  revalidatePath("/studio/artworks");
  revalidatePath(`/studio/artworks/${id}`);
  revalidatePath(`/artwork/${id}`);
  return { ok: true };
}

/** Bring an archived work back as a private draft; publishing it again is a separate step. */
export async function unarchiveArtwork(id: string): Promise<FormResult> {
  const userId = await getUserId();
  const mine = and(eq(artworks.id, id), eq(artworks.userId, userId));
  const [current] = await db.select({ lifecycleStatus: artworks.lifecycleStatus }).from(artworks).where(mine);
  if (!current) return formFail("We couldn't find that artwork.");
  if (current.lifecycleStatus !== "archived") return { ok: true };
  assertArtworkTransition("lifecycle", "archived", "draft");
  await db.update(artworks).set({ lifecycleStatus: "draft", updatedAt: new Date() }).where(mine);
  revalidatePath("/studio/artworks");
  revalidatePath(`/studio/artworks/${id}`);
  return { ok: true };
}
