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
import { canPublishArtwork } from "@/features/policy/engine";
import { logPolicyDecision } from "@/features/policy/log";
import { DECLARATION_VERSION } from "@/features/artworks/declaration";
import { assertArtworkTransition, type LifecycleStatus } from "@/features/artworks/state-machine";
import { formFail, formInvalid, type FormResult } from "@/lib/form-result";
import {
  DUPLICATE_HELD_MESSAGE,
  findNearDuplicate,
  holdForDuplicateReview,
  phashForArtworkImage,
} from "@/features/artworks/duplicate-check";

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
  status: z.enum(["available", "sold", "reserved"]).default("available"),
  category: z
    .union([z.enum(ARTWORK_CATEGORIES), z.literal("")])
    .optional()
    .transform((value) => value || null),
  /** Rupees as typed -> integer paise. Blank = price on request (null). */
  // ponytail: price_paise is int4, so ₹2 crore is the ceiling; move to bigint if that bites.
  price: z
    .union([z.string(), z.number()])
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || String(value).trim() === "") return null;
      const paise = toPaise(value);
      if (paise === null || paise > 2_000_000_000) {
        ctx.addIssue({ code: "custom", message: "Enter a price between ₹0 and ₹2,00,00,000." });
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
  if (data.imageUrl && !isOwnAsset(data.imageUrl, "artwall/artwork")) {
    return formFail(
      "That artwork image could not be verified. Please upload it again.",
      "imageUrl"
    );
  }
  const artworkId = randomUUID();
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
  // Bible §112 L1, blocking at listing: hash the image (read from Cloudinary,
  // not from the browser) and refuse to publish a near-copy of another
  // artist's public work. It is kept as a private draft and queued for review.
  const imagePhash = await phashForArtworkImage(data.imageUrl);
  const copyOf = data.isPublic && imagePhash ? await findNearDuplicate(imagePhash, userId, null) : null;
  if (copyOf) {
    // A retried submit of the same upload reuses its draft rather than making another.
    const [existing] = await db
      .select({ id: artworks.id })
      .from(artworks)
      .where(and(eq(artworks.userId, userId), eq(artworks.imageUrl, data.imageUrl!), eq(artworks.isPublic, false)))
      .limit(1);
    const heldId = existing?.id ?? artworkId;
    if (!existing) {
      await db
        .insert(artworks)
        .values({ id: artworkId, userId, ...data, isPublic: false, pricePaise: price, lifecycleStatus: "draft", imagePhash });
    }
    await holdForDuplicateReview(heldId, copyOf);
    revalidatePath("/studio/artworks");
    return formFail(DUPLICATE_HELD_MESSAGE, "imageUrl");
  }
  await db.transaction(async (tx) => {
    await tx.insert(artworks).values({ id: artworkId, userId, ...data, pricePaise: price, lifecycleStatus, imagePhash });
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
/** True while an order holds this work, or ever has when `ever`. */
async function hasOrder(artworkId: string, ever: boolean) {
  const rows = await db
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

export async function updateArtwork(id: string, input: unknown): Promise<FormResult> {
  const userId = await getUserId();
  const parsed = artworkSchema.safeParse(input);
  if (!parsed.success) return formInvalid(parsed.error);
  const { price, declarationAccepted, ...data } = parsed.data;
  const mine = and(eq(artworks.id, id), eq(artworks.userId, userId));
  const [current] = await db.select().from(artworks).where(mine);
  if (!current) return formFail("We couldn't find that artwork.");

  // No new upload keeps the image already on the record.
  const imageUrl = data.imageUrl ?? current.imageUrl;
  const imagePublicId = data.imageUrl ? data.imagePublicId : current.imagePublicId;
  if (data.imageUrl && data.imageUrl !== current.imageUrl && !isOwnAsset(data.imageUrl, "artwall/artwork")) {
    return formFail("That artwork image could not be verified. Please upload it again.", "imageUrl");
  }
  // While an order holds the work, checkout owns its availability.
  if (data.status !== current.status && (await hasOrder(id, false))) {
    return formFail("An order is holding this work, so its availability can't be changed.", "status");
  }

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

  // Bible §112 L1: a new image gets a fresh hash; an older work with none is
  // hashed when it goes public. A public work (newly, or with a new image)
  // that copies another artist's public work is refused and queued for review.
  const imageChanged = Boolean(data.imageUrl) && data.imageUrl !== current.imageUrl;
  const imagePhash =
    imageChanged || (data.isPublic && !current.imagePhash) ? await phashForArtworkImage(imageUrl) : current.imagePhash;
  if (data.isPublic && (publishing || imageChanged) && imagePhash) {
    const copyOf = await findNearDuplicate(imagePhash, userId, id);
    if (copyOf) {
      await holdForDuplicateReview(id, copyOf);
      return formFail(DUPLICATE_HELD_MESSAGE, "imageUrl");
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(artworks)
      .set({ ...data, imageUrl, imagePublicId, imagePhash, pricePaise: price, lifecycleStatus, updatedAt: new Date() })
      .where(mine);
    if (publishing) {
      await recordDeclaration(tx, id, userId);
      await recordGenesis(tx, id, userId);
    }
  });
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
      imagePhash: artworks.imagePhash,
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
  // Bible §112 L1, blocking at listing (see createArtwork).
  if (publishing) {
    const imagePhash = current.imagePhash ?? (await phashForArtworkImage(current.imageUrl));
    if (imagePhash && !current.imagePhash) {
      await db.update(artworks).set({ imagePhash }).where(and(eq(artworks.id, id), eq(artworks.userId, userId)));
    }
    const copyOf = imagePhash ? await findNearDuplicate(imagePhash, userId, id) : null;
    if (copyOf) {
      await holdForDuplicateReview(id, copyOf);
      throw new Error(DUPLICATE_HELD_MESSAGE);
    }
  }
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
