import "server-only";

import { randomUUID } from "crypto";

import { normalisePhash, phashMaxDistance } from "@/features/artworks/duplicate-image";
import { fetchImagePhash, isOwnAsset, publicIdFromUrl } from "@/lib/cloudinary";
import { pool } from "@/lib/db/index";

/**
 * Bible §112 L1 at listing: is this image a near-copy of another artist's
 * published work? Server side only; the hash is read from Cloudinary, never
 * taken from the browser.
 */

const ARTWORK_FOLDER = "artwall/artwork";

/** The perceptual hash of an artwork image URL, or null when it cannot be had. */
export async function phashForArtworkImage(imageUrl: string | null | undefined): Promise<string | null> {
  if (!imageUrl || !isOwnAsset(imageUrl, ARTWORK_FOLDER)) return null;
  const publicId = publicIdFromUrl(imageUrl, ARTWORK_FOLDER);
  if (!publicId) return null;
  return normalisePhash(await fetchImagePhash(publicId));
}

export interface NearDuplicate {
  artworkId: string;
  distance: number;
}

/**
 * The closest public work by ANOTHER user within the configured distance, or
 * null. An artist's own works never block each other (editions, prints and
 * re-photographs of one piece are legitimate).
 */
export async function findNearDuplicate(
  phash: string,
  ownerId: string,
  excludeArtworkId: string | null
): Promise<NearDuplicate | null> {
  const { rows } = await pool.query<{ id: string; distance: number }>(
    `select a.id, bit_count(('x' || a.image_phash)::bit(64) # ('x' || $1::text)::bit(64))::int as distance
       from artworks a
      where a.image_phash is not null
        and a."isPublic"
        and a."userId" <> $2
        and a.id <> coalesce($3::text, '')
        and bit_count(('x' || a.image_phash)::bit(64) # ('x' || $1::text)::bit(64)) <= $4
      order by distance, a.id
      limit 1`,
    [phash, ownerId, excludeArtworkId, phashMaxDistance()]
  );
  return rows[0] ? { artworkId: rows[0].id, distance: rows[0].distance } : null;
}

/**
 * Put the work in the content admins' moderation queue (content_reports,
 * 0098) as a possible copy. One open automatic report per work: a retried
 * publish does not pile up duplicates.
 */
export async function holdForDuplicateReview(artworkId: string, match: NearDuplicate): Promise<void> {
  await pool.query(
    `insert into content_reports (id, subject_type, subject_id, reporter_user_id, reason, note)
     select $1, 'artwork', $2, null, 'stolen_copied', $3
     where not exists (
       select 1 from content_reports
        where subject_type = 'artwork' and subject_id = $2 and reporter_user_id is null
          and reason = 'stolen_copied' and status in ('open', 'reviewing')
     )`,
    [
      randomUUID(),
      artworkId,
      `Automatic check (Bible §112 L1): the image closely matches public artwork ${match.artworkId} (${match.distance} of 64 bits differ). Publishing was refused until reviewed.`,
    ]
  );
}

export const DUPLICATE_HELD_MESSAGE =
  "This image closely matches another artist's published work, so it has been sent for review before it can go public. It is saved as a private draft; there is no need to submit it again.";
