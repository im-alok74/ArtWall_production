import "server-only";

import { getSql } from "@/lib/db";

/**
 * Artist-facing analytics (Phase 1, F21).
 *
 * Aggregate counts only — the same privacy story as reactions. An artist sees
 * how many people scanned their work and which piece drew the crowd; they do
 * not see who, because we never recorded who.
 */

export interface ArtworkEngagement {
  artworkId: string;
  title: string;
  scans: number;
  scansLast7d: number;
  reactions: number;
}

export interface ScanStats {
  totalScans: number;
  scansLast7d: number;
  totalReactions: number;
  perArtwork: ArtworkEngagement[];
}

/**
 * "Who's looking" on /physical-wall/bookings. A scan is either a wall label
 * opened at /q (pw_scans, written by recordScan) or a verified ArtTag scan at
 * /tag, NFC or QR (art_tag_scans, written by resolveTagScan). The two are
 * separate events from separate pages and no path writes one scan to both
 * tables, so adding them counts each scan once.
 *
 * A tag scan belongs to the work the tag is bound to now, and only from when
 * it was bound (bound_at): a tag moved over from another work does not bring
 * that work's scans with it.
 */
export async function myScanStats(artistId: string): Promise<ScanStats> {
  const empty: ScanStats = {
    totalScans: 0,
    scansLast7d: 0,
    totalReactions: 0,
    perArtwork: [],
  };

  try {
    const sql = getSql();
    const rows = (await sql`
      select a.id as "artworkId",
             coalesce(a.title, 'Untitled') as title,
             wall.n + tag.n as scans,
             wall.n7 + tag.n7 as "scansLast7d",
             (select coalesce(sum(r.count), 0)::int from pw_reactions r
              where r.artwork_id = a.id) as reactions
      from artworks a
      cross join lateral (
        select count(*)::int as n,
               (count(*) filter (where s.created_at > now() - interval '7 days'))::int as n7
        from pw_scans s
        where s.artwork_id = a.id
      ) wall
      cross join lateral (
        select count(*)::int as n,
               (count(*) filter (where ts.scanned_at > now() - interval '7 days'))::int as n7
        from art_tag_scans ts
        join art_tags t on t.id = ts.tag_id
        where t.artwork_id = a.id and ts.scanned_at >= t.bound_at
      ) tag
      where a."userId" = ${artistId}
      order by scans desc, title asc
      limit 50
    `) as {
      artworkId: string;
      title: string;
      scans: number;
      scansLast7d: number;
      reactions: number;
    }[];

    return {
      totalScans: rows.reduce((sum, r) => sum + Number(r.scans), 0),
      scansLast7d: rows.reduce((sum, r) => sum + Number(r.scansLast7d), 0),
      totalReactions: rows.reduce((sum, r) => sum + Number(r.reactions), 0),
      perArtwork: rows.map((r) => ({
        artworkId: r.artworkId,
        title: r.title,
        scans: Number(r.scans),
        scansLast7d: Number(r.scansLast7d),
        reactions: Number(r.reactions),
      })),
    };
  } catch (error) {
    console.error("[physical-wall] Could not read scan stats", error);
    return empty;
  }
}