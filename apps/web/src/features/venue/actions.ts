"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { recordAudit } from "@/features/physical-wall/audit";
import { getActor, listOwnVenues, requireRole, requireVenueRole } from "@/features/physical-wall/authorize";
import {
  type ActionState,
  fail,
  formInput,
  inTransaction,
  newId,
  ok,
  PreconditionError,
  readSafely,
} from "@/features/physical-wall/actions/shared";
import { VENUE_TYPES } from "@/features/wallos/wall-manager/venue-types";
import { WAAS_TIERS } from "@/features/venue/tiers";
import { getSql } from "@/lib/db";

/**
 * Venue Owner self-serve (Bible §12 WaaS, §35, Locked Rule 34).
 *
 * A signed-in user registers their place: an organization, a venue, and a
 * venue_owner grant on it (0117). The owner then adds walls and slots, and
 * can hand day-to-day running to a Wall Manager or bring in a Wall
 * Consultant. The venue starts unlisted; listing on /walls stays the Wall
 * Manager's switch (/wall-manager), and an owner may also be their own
 * manager by granting themselves the role.
 *
 * Nothing here touches user.role or the admin axis.
 */

const MAX_VENUES_PER_OWNER = 5;
const idSchema = z.string({ error: "Which one?" }).trim().min(1, "Which one?").max(64);

const registerSchema = z.object({
  organizationName: z.string({ error: "Name the business." }).trim().min(2, "Name the business.").max(160),
  venueName: z.string({ error: "Name the venue." }).trim().min(2, "Name the venue.").max(160),
  venueType: z.enum(VENUE_TYPES, { error: "Pick what kind of place this is." }),
  addressLine: z.string().trim().max(300).optional(),
  city: z.string({ error: "Which city?" }).trim().min(2, "Which city?").max(120),
  state: z.string().trim().max(120).optional(),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "A PIN code is 6 digits.")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  waasTier: z.enum(WAAS_TIERS, { error: "Choose a plan." }),
});

/** Register a venue and become its owner. */
export async function registerVenueForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requireRole("artist");
    const input = formInput(registerSchema, formData);
    const owned = await listOwnVenues(actor, "venue_owner");
    if (owned.length >= MAX_VENUES_PER_OWNER) {
      throw new PreconditionError(`You can register up to ${MAX_VENUES_PER_OWNER} venues. Contact us for more.`);
    }

    const orgId = newId("org");
    const venueId = newId("venue");
    await inTransaction(async (client) => {
      await client.query(`insert into organizations (id, name) values ($1, $2)`, [orgId, input.organizationName]);
      await client.query(
        `insert into venues (id, organization_id, name, venue_type, address_line, city, state, pincode, waas_tier, created_by, listed)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false)`,
        [venueId, orgId, input.venueName, input.venueType, input.addressLine ?? null, input.city, input.state ?? null,
          input.pincode ?? null, input.waasTier, actor.id]
      );
      await client.query(
        `insert into venue_role_assignments (id, user_id, venue_id, role, granted_by) values ($1, $2, $3, 'venue_owner', $2)`,
        [newId("vra"), actor.id, venueId]
      );
    });

    await recordAudit({
      actor,
      action: "venue.registered",
      subjectType: "venue",
      subjectId: venueId,
      after: { organizationId: orgId, waasTier: input.waasTier },
    });
    revalidatePath("/venue");
    return ok("Your venue is registered.", { venueId });
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

export type OwnedVenue = {
  id: string;
  name: string;
  city: string | null;
  venueType: string | null;
  waasTier: string;
  listed: boolean;
  wallCount: number;
  slotCount: number;
  liveCount: number;
};

/** The signed-in user's venues as owner. Empty when signed out. */
export async function listMyOwnedVenues(): Promise<OwnedVenue[]> {
  return readSafely("listMyOwnedVenues", [], async () => {
    const actor = await getActor();
    const ids = await listOwnVenues(actor, "venue_owner");
    if (ids.length === 0) return [];
    const sql = getSql();
    const rows = (await sql`
      select v.id, v.name, v.city, v.venue_type, v.waas_tier, v.listed,
        (select count(*) from walls w join rooms_zones r on r.id = w.room_zone_id join floors f on f.id = r.floor_id
           join buildings b on b.id = f.building_id where b.venue_id = v.id)::int as wall_count,
        (select count(*) from slots s join walls w on w.id = s.wall_id join rooms_zones r on r.id = w.room_zone_id
           join floors f on f.id = r.floor_id join buildings b on b.id = f.building_id where b.venue_id = v.id)::int as slot_count,
        (select count(*) from exhibitions e join slots s on s.id = e.wall_slot_id join walls w on w.id = s.wall_id
           join rooms_zones r on r.id = w.room_zone_id join floors f on f.id = r.floor_id
           join buildings b on b.id = f.building_id where b.venue_id = v.id and e.status = 'published')::int as live_count
      from venues v where v.id = any(${ids})
      order by v.created_at
    `) as {
      id: string;
      name: string;
      city: string | null;
      venue_type: string | null;
      waas_tier: string;
      listed: boolean;
      wall_count: number;
      slot_count: number;
      live_count: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      venueType: r.venue_type,
      waasTier: r.waas_tier,
      listed: r.listed,
      wallCount: r.wall_count,
      slotCount: r.slot_count,
      liveCount: r.live_count,
    }));
  });
}

export type VenueDashboard = {
  venue: { id: string; name: string; city: string | null; venueType: string | null; waasTier: string; listed: boolean };
  walls: { id: string; name: string; widthCm: number | null; heightCm: number | null; slots: { id: string; label: string; live: string | null }[] }[];
  team: { id: string; role: string; name: string | null; email: string }[];
};

/** Everything the owner's dashboard shows. Owner of that venue only. */
export async function getVenueDashboard(venueId: string): Promise<VenueDashboard | null> {
  return readSafely("getVenueDashboard", null, async () => {
    const id = idSchema.parse(venueId);
    await requireVenueRole(id, "venue_owner");
    const sql = getSql();
    const [venue] = (await sql`
      select id, name, city, venue_type, waas_tier, listed from venues where id = ${id}
    `) as { id: string; name: string; city: string | null; venue_type: string | null; waas_tier: string; listed: boolean }[];
    if (!venue) return null;
    const wallRows = (await sql`
      select w.id, w.name, w.width_cm, w.height_cm
      from walls w join rooms_zones r on r.id = w.room_zone_id join floors f on f.id = r.floor_id
      join buildings b on b.id = f.building_id
      where b.venue_id = ${id} order by w.created_at
    `) as { id: string; name: string; width_cm: number | null; height_cm: number | null }[];
    const slotRows = wallRows.length
      ? ((await sql`
          select s.id, s.label, s.wall_id,
            (select e.title from exhibitions e where e.wall_slot_id = s.id and e.status = 'published' limit 1) as live
          from slots s where s.wall_id = any(${wallRows.map((w) => w.id)}) order by s.created_at
        `) as { id: string; label: string; wall_id: string; live: string | null }[])
      : [];
    const team = (await sql`
      select a.id, a.role, u.name, u.email from venue_role_assignments a join "user" u on u.id = a.user_id
      where a.venue_id = ${id} and a.revoked_at is null order by a.role, a.granted_at
    `) as { id: string; role: string; name: string | null; email: string }[];
    return {
      venue: {
        id: venue.id,
        name: venue.name,
        city: venue.city,
        venueType: venue.venue_type,
        waasTier: venue.waas_tier,
        listed: venue.listed,
      },
      walls: wallRows.map((w) => ({
        id: w.id,
        name: w.name,
        widthCm: w.width_cm,
        heightCm: w.height_cm,
        slots: slotRows.filter((s) => s.wall_id === w.id).map(({ id: sid, label, live }) => ({ id: sid, label, live })),
      })),
      team,
    };
  });
}

const cm = z.coerce.number().int("Use whole centimetres.").positive("A size has to be more than zero.").max(10_000).optional();
const addWallSchema = z.object({
  venueId: idSchema,
  name: z.string({ error: "Name the wall." }).trim().min(1, "Name the wall.").max(160),
  widthCm: z.literal("").transform(() => undefined).or(cm),
  heightCm: z.literal("").transform(() => undefined).or(cm),
});

/**
 * Add a wall. The hierarchy (Rule 31: venue > building > floor > room > wall)
 * still holds: an owner who has not described buildings gets one default
 * "Main building / Ground floor / Main room" chain, created once.
 */
export async function addVenueWallForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const input = formInput(addWallSchema, formData);
    const actor = await requireVenueRole(input.venueId, "venue_owner");
    const sql = getSql();
    let [room] = (await sql`
      select r.id from rooms_zones r join floors f on f.id = r.floor_id join buildings b on b.id = f.building_id
      where b.venue_id = ${input.venueId} order by r.created_at limit 1
    `) as { id: string }[];
    if (!room) {
      const b = newId("bldg"), f = newId("floor"), r = newId("zone");
      await inTransaction(async (client) => {
        await client.query(`insert into buildings (id, venue_id, name) values ($1, $2, 'Main building')`, [b, input.venueId]);
        await client.query(`insert into floors (id, building_id, name) values ($1, $2, 'Ground floor')`, [f, b]);
        await client.query(`insert into rooms_zones (id, floor_id, name) values ($1, $2, 'Main room')`, [r, f]);
      });
      room = { id: r };
    }
    const wallId = newId("wall");
    await sql`
      insert into walls (id, room_zone_id, name, width_cm, height_cm)
      values (${wallId}, ${room.id}, ${input.name}, ${input.widthCm ?? null}, ${input.heightCm ?? null})
    `;
    await recordAudit({ actor, action: "venue.wall-added", subjectType: "venue", subjectId: input.venueId, after: { wallId } });
    revalidatePath(`/venue/${input.venueId}`);
    return ok(`Wall "${input.name}" added.`);
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

const addSlotSchema = z.object({
  venueId: idSchema,
  wallId: idSchema,
  label: z.string({ error: "Label the slot." }).trim().min(1, "Label the slot.").max(40),
});

/** Add a slot (commercial unit, Rule 33) to one of the owner's walls. */
export async function addVenueSlotForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const input = formInput(addSlotSchema, formData);
    const actor = await requireVenueRole(input.venueId, "venue_owner");
    const sql = getSql();
    const [wall] = (await sql`
      select w.id from walls w join rooms_zones r on r.id = w.room_zone_id join floors f on f.id = r.floor_id
      join buildings b on b.id = f.building_id where w.id = ${input.wallId} and b.venue_id = ${input.venueId}
    `) as { id: string }[];
    if (!wall) throw new PreconditionError("That wall is not part of this venue.");
    const slotId = newId("slot");
    await sql`insert into slots (id, wall_id, label) values (${slotId}, ${wall.id}, ${input.label})`;
    await recordAudit({ actor, action: "venue.slot-added", subjectType: "venue", subjectId: input.venueId, after: { slotId } });
    revalidatePath(`/venue/${input.venueId}`);
    return ok(`Slot ${input.label} added.`);
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

const teamSchema = z.object({
  venueId: idSchema,
  email: z.string({ error: "Whose email?" }).trim().toLowerCase().email("Enter a valid email."),
  role: z.enum(["wall_manager", "wall_consultant"], { error: "Choose a role." }),
});

/** The owner hands running the walls to a Wall Manager, or adds a Consultant (Rules 34-35). */
export async function grantVenueTeamForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const input = formInput(teamSchema, formData);
    const actor = await requireVenueRole(input.venueId, "venue_owner");
    const sql = getSql();
    const users = (await sql`select id from "user" where lower(email) = ${input.email} limit 1`) as { id: string }[];
    if (users.length === 0) throw new PreconditionError(`No ArtWall account uses ${input.email}. They need to sign up first.`);
    const id = newId("vra");
    const inserted = (await sql`
      insert into venue_role_assignments (id, user_id, venue_id, role, granted_by)
      values (${id}, ${users[0].id}, ${input.venueId}, ${input.role}, ${actor.id})
      on conflict do nothing returning id
    `) as { id: string }[];
    if (inserted.length === 0) return ok(`${input.email} already has that role here.`);
    await recordAudit({
      actor,
      action: "venue_role.granted",
      subjectType: "venue",
      subjectId: input.venueId,
      after: { assignmentId: id, userId: users[0].id, role: input.role, by: "venue_owner" },
    });
    revalidatePath(`/venue/${input.venueId}`);
    revalidatePath("/wall-manager");
    return ok(`${input.email} added to your venue team.`);
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

const removeSchema = z.object({ venueId: idSchema, assignmentId: idSchema });

/** Remove a Wall Manager or Consultant. The owner role itself is not removable here. */
export async function removeVenueTeamForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const input = formInput(removeSchema, formData);
    const actor = await requireVenueRole(input.venueId, "venue_owner");
    const sql = getSql();
    const rows = (await sql`
      update venue_role_assignments set revoked_at = now(), revoked_by = ${actor.id}
      where id = ${input.assignmentId} and venue_id = ${input.venueId} and revoked_at is null
        and role in ('wall_manager', 'wall_consultant')
      returning user_id, role
    `) as { user_id: string; role: string }[];
    if (rows.length === 0) return fail("Already removed or not found.");
    await recordAudit({
      actor,
      action: "venue_role.revoked",
      subjectType: "venue",
      subjectId: input.venueId,
      after: { assignmentId: input.assignmentId, userId: rows[0].user_id, role: rows[0].role, by: "venue_owner" },
    });
    revalidatePath(`/venue/${input.venueId}`);
    return ok("Removed from the team.");
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}
