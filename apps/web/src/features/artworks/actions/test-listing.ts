"use server";

import { z } from "zod";

import { artworkPriceRangeMessage, isArtworkPriceInRange, minArtworkPricePaise } from "@/features/artworks/price-bounds";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import { attempt, inTransaction, parseInput, PreconditionError, readSafely, type Result } from "@/features/physical-wall/actions/shared";
import { toPaise } from "@/features/physical-wall/money";
import { expireCatalog } from "@/lib/catalog-cache";
import { pool } from "@/lib/db/index";

/**
 * Admin test listings (0139).
 *
 * Bible §A4 keeps every price at ₹500 or more, so the team cannot run a real
 * purchase end to end without paying ₹500 plus shipping each time. A finance
 * or super admin can flag one work as a test listing: its price may then go
 * down to ₹1, checkout charges no shipping for it, and it is left out of every
 * public listing, while its own page stays reachable by direct link so it can
 * be bought.
 *
 * Only `finance_admin` (and `super_admin`, which `requireAdminRole` always
 * lets through) can set or clear the flag, every change is audited with the
 * actor, the reason and the before/after, and the artist's own edit path
 * never writes the column. Clearing the flag puts the normal floor back: a
 * price below ₹500 is replaced by "price on request" (null) unless a new
 * normal price is given, so a flagged price cannot outlive the flag.
 */

const ROLE = "finance_admin" as const;

const artworkId = z.string().trim().min(1, "Artwork id is required.").max(64);
const reason = z.string().trim().min(5, "Give a reason (at least 5 characters).").max(500);
/** Rupees as typed; blank keeps the current price. The range is checked below, once the flag's state is known. */
const price = z
  .union([z.string(), z.number()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || String(value).trim() === "") return null;
    const paise = toPaise(value);
    if (paise === null || !isArtworkPriceInRange(paise, true)) {
      ctx.addIssue({ code: "custom", message: artworkPriceRangeMessage(true) });
      return z.NEVER;
    }
    return paise;
  });
const setSchema = z.object({ artworkId, on: z.boolean(), price, reason });

export interface TestListing {
  artworkId: string;
  title: string;
  artistName: string | null;
  pricePaise: number | null;
  isPublic: boolean;
  status: string;
  setAt: string | null;
}

/** Finance admin only: every work flagged as a test listing, newest first. */
export async function listTestListings(): Promise<TestListing[]> {
  return readSafely("listTestListings", [], async () => {
    await requireAdminRole(ROLE);
    const { rows } = await pool.query<{
      id: string; title: string; artist_name: string | null; price_paise: number | null; is_public: boolean; status: string; test_listing_set_at: Date | null;
    }>(
      `select a.id, a.title, coalesce(p."displayName", u.name) as artist_name, a.price_paise, a."isPublic" as is_public, a.status, a.test_listing_set_at
       from artworks a
       left join artist_profiles p on p."userId" = a."userId"
       left join "user" u on u.id = a."userId"
       where a.is_test_listing
       order by a.test_listing_set_at desc nulls last, a.id
       limit 200`
    );
    return rows.map((r) => ({
      artworkId: r.id,
      title: r.title,
      artistName: r.artist_name,
      pricePaise: r.price_paise,
      isPublic: r.is_public,
      status: r.status,
      setAt: r.test_listing_set_at ? r.test_listing_set_at.toISOString() : null,
    }));
  });
}

/**
 * Turn a work's test-listing flag on or off, with a reason.
 *
 * On: optionally set its price, from ₹1. Saving again while it is on only
 * changes the price. Off: the ₹500 floor is back, so a price under it is
 * cleared to "price on request" unless a new price of ₹500 or more is given.
 */
export async function setTestListing(raw: z.input<typeof setSchema>): Promise<Result<{ isTestListing: boolean; pricePaise: number | null }>> {
  return attempt("setTestListing", async () => {
    const input = parseInput(setSchema, raw);
    const actor = await requireAdminRole(ROLE);
    const after = await inTransaction(async (client) => {
      const found = await client.query<{ is_test_listing: boolean; price_paise: number | null }>(
        `select is_test_listing, price_paise from artworks where id = $1 for update`,
        [input.artworkId]
      );
      const current = found.rows[0];
      if (!current) throw new PreconditionError("Artwork not found.");

      let nextPrice = input.price ?? current.price_paise;
      if (input.on) {
        if (current.is_test_listing && input.price === null) throw new PreconditionError("This work is already a test listing.");
      } else {
        if (!current.is_test_listing) throw new PreconditionError("This work is not a test listing.");
        if (input.price !== null && !isArtworkPriceInRange(input.price)) throw new PreconditionError(artworkPriceRangeMessage());
        if (nextPrice !== null && nextPrice < minArtworkPricePaise()) nextPrice = null;
      }

      await client.query(
        `update artworks
            set is_test_listing = $2,
                test_listing_set_at = case when $2 then coalesce(test_listing_set_at, now()) end,
                price_paise = $3,
                "updatedAt" = now()
          where id = $1`,
        [input.artworkId, input.on, nextPrice]
      );
      const state = { isTestListing: input.on, pricePaise: nextPrice };
      await recordAuditIn(client, {
        actor,
        action: input.on ? "artwork.test_listing.on" : "artwork.test_listing.off",
        subjectType: "artwork",
        subjectId: input.artworkId,
        before: { isTestListing: current.is_test_listing, pricePaise: current.price_paise },
        after: { ...state, reason: input.reason },
        justification: input.reason,
      });
      return state;
    });
    expireCatalog();
    return after;
  });
}
