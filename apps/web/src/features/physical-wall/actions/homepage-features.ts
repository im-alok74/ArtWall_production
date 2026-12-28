"use server";

import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { heroCandidates } from "@/features/home/hero-data";
import { heroIneligibility } from "@/features/home/hero-selection";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import { attempt, inTransaction, parseInput, PreconditionError, readSafely, type Result } from "@/features/physical-wall/actions/shared";
import { expireCatalog } from "@/lib/catalog-cache";
import { pool } from "@/lib/db/index";
import { artworks } from "@/lib/db/schema";

/**
 * The homepage hero's picks (0134). Content Admin only (Bible §24 Part 1:
 * Content owns what the public surfaces show). The rule a pick must pass is
 * features/home/hero-selection.ts, the same one the hero applies on every read.
 */

const artworkId = z.string().trim().min(1, "Artwork id is required.").max(64);
const justification = z.string().trim().min(5, "Write a justification (at least 5 characters).").max(500);
const featureSchema = z.object({ artworkId, justification });

export interface HomepageFeature {
  artworkId: string;
  title: string;
  featuredAt: string;
  /** Why the hero is not showing this pick right now, or null when it is showable. */
  hiddenBecause: string | null;
}

/** Content admin only: the current picks, newest first, each with whether the hero can show it. */
export async function listHomepageFeatures(): Promise<HomepageFeature[]> {
  return readSafely("listHomepageFeatures", [], async () => {
    await requireAdminRole("content_admin");
    const { rows } = await pool.query<{ artwork_id: string; title: string; featured_at: Date }>(
      `select f.artwork_id, a.title, f.featured_at
       from homepage_features f join artworks a on a.id = f.artwork_id
       order by f.featured_at desc limit 200`
    );
    if (rows.length === 0) return [];
    const candidates = await heroCandidates(inArray(artworks.id, rows.map((r) => r.artwork_id)), rows.length);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    return rows.map((r) => {
      const c = byId.get(r.artwork_id);
      return {
        artworkId: r.artwork_id,
        title: r.title,
        featuredAt: r.featured_at.toISOString(),
        hiddenBecause: c ? heroIneligibility(c) : "The artist has no public profile.",
      };
    });
  });
}

/** Content admin only. Refuses a work the hero would never show, and says why. */
export async function featureOnHomepage(raw: z.input<typeof featureSchema>): Promise<Result> {
  return attempt("featureOnHomepage", async () => {
    const input = parseInput(featureSchema, raw);
    const actor = await requireAdminRole("content_admin");
    const [candidate] = await heroCandidates(eq(artworks.id, input.artworkId), 1);
    if (!candidate) throw new PreconditionError("Artwork not found, or its artist has no public profile.");
    const reason = heroIneligibility(candidate);
    if (reason) throw new PreconditionError(`${reason} It cannot be featured on the homepage.`);
    await inTransaction(async (client) => {
      const inserted = await client.query(
        `insert into homepage_features (artwork_id, featured_by) values ($1, $2) on conflict (artwork_id) do nothing`,
        [input.artworkId, actor.id]
      );
      if (!inserted.rowCount) throw new PreconditionError("This artwork is already featured.");
      await recordAuditIn(client, {
        actor,
        action: "artwork.homepage_feature",
        subjectType: "artwork",
        subjectId: input.artworkId,
        justification: input.justification,
      });
    });
    expireCatalog();
    return null;
  });
}

/** Content admin only. */
export async function unfeatureFromHomepage(rawArtworkId: string, rawJustification: string): Promise<Result> {
  return attempt("unfeatureFromHomepage", async () => {
    const id = parseInput(artworkId, rawArtworkId);
    const why = parseInput(justification, rawJustification);
    const actor = await requireAdminRole("content_admin");
    await inTransaction(async (client) => {
      const removed = await client.query("delete from homepage_features where artwork_id = $1", [id]);
      if (!removed.rowCount) throw new PreconditionError("This artwork is not featured.");
      await recordAuditIn(client, {
        actor,
        action: "artwork.homepage_unfeature",
        subjectType: "artwork",
        subjectId: id,
        justification: why,
      });
    });
    expireCatalog();
    return null;
  });
}
