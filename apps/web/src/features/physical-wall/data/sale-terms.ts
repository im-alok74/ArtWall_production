import "server-only";

import type { CommissionTerms } from "@/features/physical-wall/agreement";
import { getSql } from "@/lib/db";

/**
 * The rates the exhibition agreement states for a sale (Bible §A15, §91, §A2).
 *
 * Read from the same rows checkout prices a sale with, so the agreement and
 * the money can never disagree:
 *
 *  - the open `commission_policy_versions` row (`effective_to is null`) for
 *    the platform share and the curator/venue share, exactly as
 *    `getOpenCommissionSplit` and the artwork page's split preview read it;
 *  - the active `mint_royalty` row in `commission_policies` for the royalty a
 *    work carries until the artist sets its own, the same default the
 *    mint commitment uses;
 *  - `artwork_royalties` (0110) for a work whose own royalty was approved.
 *
 * This is the marketplace commission on the artwork's sale. The venue's cut of
 * the slot fee (`venue_revenue_share`) is a different thing: it comes out of
 * the booking fee the artist already sees in clause 2, not out of a sale, so
 * it has no place in the sale clause.
 *
 * Returns null when either policy is missing. The agreement then says no
 * commission policy is in force, and `signAgreement` refuses to sign it.
 */
export async function getCommissionTerms(): Promise<CommissionTerms | null> {
  const sql = getSql();
  const [splits, royalties] = await Promise.all([
    sql`
      select version, platform_bps, curator_bps, venue_bps
      from commission_policy_versions
      where effective_to is null
      limit 1
    `,
    sql`
      select rate_bps from commission_policies
      where kind = 'mint_royalty' and active
      order by created_at desc
      limit 1
    `,
  ]);

  const split = splits[0];
  const royalty = royalties[0];
  if (!split || !royalty) return null;

  return {
    policyVersion: Number(split.version),
    platformBps: Number(split.platform_bps),
    curatorShareBps: Number(split.curator_bps) + Number(split.venue_bps),
    defaultRoyaltyBps: Number(royalty.rate_bps),
  };
}

/** Each work's own approved royalty (0110), or `defaultBps` where it has none. */
export async function royaltiesFor(
  artworkIds: string[],
  defaultBps: number
): Promise<Map<string, number>> {
  const result = new Map(artworkIds.map((id) => [id, defaultBps]));
  if (artworkIds.length === 0) return result;

  const sql = getSql();
  const rows = (await sql`
    select artwork_id, royalty_bps from artwork_royalties
    where artwork_id = any(${artworkIds}::text[])
  `) as Record<string, unknown>[];

  for (const row of rows) result.set(String(row.artwork_id), Number(row.royalty_bps));
  return result;
}
