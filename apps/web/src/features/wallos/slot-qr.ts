import "server-only";

import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/index";
import {
  artistProfiles,
  artworks,
  buildings,
  exhibitionArtworks,
  exhibitions,
  floors,
  roomsZones,
  venues,
  walls,
  wallosSlots,
} from "@/lib/db/schema";
import { notBlocked } from "@/features/marketplace/not-blocked";
import { getTokenForSubject } from "@/features/physical-wall/data/tokens";
import { mintQrToken, verifyQrToken } from "@/features/physical-wall/qr";
import { getSql } from "@/lib/db";

/**
 * Permanent slot QR (Bible §33, Locked Rules 21-22, Invariant 12): the code
 * printed on a wall identifies the SLOT, never an artwork. Scanning resolves
 * QR -> slot -> current live exhibition -> its artworks, so the same sticker
 * keeps working as shows rotate, and an empty slot is still a valid scan.
 */

/** The slot's live token, issued once and never expiring. Null for an unknown slot. */
export async function ensureSlotQrToken(slotId: string): Promise<string | null> {
  const [slot] = await db.select({ id: wallosSlots.id }).from(wallosSlots).where(eq(wallosSlots.id, slotId));
  if (!slot) return null;
  const existing = await getTokenForSubject("slot", slotId);
  if (existing && verifyQrToken(existing)) return existing;
  const sql = getSql();
  // A token this server did not sign (seed data, or one signed with another
  // QR key) never resolves at /q, so printing it would put a dead code on the
  // wall. Retire it and issue a signed one.
  if (existing) await sql`update pw_qr_tokens set revoked_at = now() where token = ${existing}`;
  const token = mintQrToken();
  await sql`insert into pw_qr_tokens (token, subject_type, subject_id) values (${token}, 'slot', ${slotId})`;
  return token;
}

export type SlotPublicView = {
  slotId: string;
  slotLabel: string;
  /** 0120: active | paused | decommissioned. */
  status: string;
  wallName: string;
  roomName: string;
  venueName: string;
  city: string | null;
  exhibition: { id: string; title: string; endDate: string | null } | null;
  artworks: { id: string; title: string; imageUrl: string | null; artistName: string | null }[];
};

/**
 * What a visitor sees after scanning: where they are and what hangs here now.
 * Only public works are listed (Rule 40: nothing private on a public card).
 */
export async function getSlotPublicView(slotId: string): Promise<SlotPublicView | null> {
  const [slot] = await db
    .select({
      slotId: wallosSlots.id,
      slotLabel: wallosSlots.label,
      status: wallosSlots.status,
      wallName: walls.name,
      roomName: roomsZones.name,
      venueName: venues.name,
      city: venues.city,
    })
    .from(wallosSlots)
    .innerJoin(walls, eq(walls.id, wallosSlots.wallId))
    .innerJoin(roomsZones, eq(roomsZones.id, walls.roomZoneId))
    .innerJoin(floors, eq(floors.id, roomsZones.floorId))
    .innerJoin(buildings, eq(buildings.id, floors.buildingId))
    .innerJoin(venues, eq(venues.id, buildings.venueId))
    .where(eq(wallosSlots.id, slotId));
  if (!slot) return null;

  const [show] = await db
    .select({ id: exhibitions.id, title: exhibitions.title, endDate: exhibitions.endDate })
    .from(exhibitions)
    .where(and(eq(exhibitions.wallSlotId, slotId), eq(exhibitions.status, "published")))
    .limit(1);

  const works = show
    ? await db
        .select({
          id: artworks.id,
          title: artworks.title,
          imageUrl: artworks.imageUrl,
          artistName: artistProfiles.displayName,
        })
        .from(exhibitionArtworks)
        .innerJoin(artworks, eq(artworks.id, exhibitionArtworks.artworkId))
        // §A13: an artist is named only once their own profile is published, the
        // same narrowed join the exhibition page and the virtual wall use. A work
        // under a live staff block is not listed (or put on the share card).
        .leftJoin(artistProfiles, and(eq(artistProfiles.userId, artworks.userId), eq(artistProfiles.published, true)))
        .where(and(eq(exhibitionArtworks.exhibitionId, show.id), eq(artworks.isPublic, true), notBlocked))
    : [];

  return {
    ...slot,
    exhibition: show ? { id: show.id, title: show.title, endDate: show.endDate ? String(show.endDate) : null } : null,
    artworks: works,
  };
}
