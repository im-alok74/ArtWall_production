"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { recordAudit } from "@/features/physical-wall/audit";
import { requireAdminRole, VENUE_ROLES } from "@/features/physical-wall/authorize";
import {
  type ActionState,
  fail,
  formInput,
  newId,
  ok,
  PreconditionError,
  readSafely,
} from "@/features/physical-wall/actions/shared";
import { getSql } from "@/lib/db";

/**
 * Grant and revoke the venue-scoped WallOS roles (Bible §13/§35, migration
 * 0081): Wall Manager and Wall Consultant, one venue per grant. Before this
 * nothing could write venue_role_assignments except raw SQL, so the
 * /wall-manager screen always said "you manage no venues".
 *
 * Granted by a Wall Network admin (venue_admin, or super_admin), the same
 * role that builds the venue in the WallOS editor. Locked Rules 34-35: the
 * two roles stay distinct, and neither touches the admin axis (no
 * user.role change).
 */
const ADMIN_WALLOS_PATH = "/physical-wall/admin/wallos";

const grantSchema = z.object({
  venueId: z.string({ error: "Which venue?" }).trim().min(1, "Which venue?").max(64),
  email: z.string({ error: "Whose email?" }).trim().toLowerCase().email("Enter a valid email."),
  role: z.enum(VENUE_ROLES, { error: "Choose a role." }),
});
const revokeSchema = z.object({
  assignmentId: z.string({ error: "Which grant?" }).trim().min(1, "Which grant?").max(64),
});

export async function grantVenueRoleByEmail(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requireAdminRole("venue_admin");
    const { venueId, email, role } = formInput(grantSchema, formData);
    const sql = getSql();

    const venues = (await sql`select id, name from venues where id = ${venueId} limit 1`) as { id: string; name: string }[];
    if (venues.length === 0) throw new PreconditionError("That venue no longer exists.");
    const users = (await sql`select id from "user" where lower(email) = ${email} limit 1`) as { id: string }[];
    if (users.length === 0) throw new PreconditionError(`No ArtWall account uses ${email}. They need to sign up first.`);
    const userId = users[0].id;

    const id = newId("vra");
    const inserted = (await sql`
      insert into venue_role_assignments (id, user_id, venue_id, role, granted_by)
      values (${id}, ${userId}, ${venueId}, ${role}, ${actor.id})
      on conflict do nothing
      returning id
    `) as { id: string }[];
    if (inserted.length === 0) return ok(`${email} already holds that role here.`);

    await recordAudit({
      actor,
      action: "venue_role.granted",
      subjectType: "venue",
      subjectId: venueId,
      after: { assignmentId: id, userId, role },
    });
    revalidatePath(ADMIN_WALLOS_PATH);
    revalidatePath("/wall-manager");
    return ok(`${email} can now act as ${role === "wall_manager" ? "Wall Manager" : "Wall Consultant"} for ${venues[0].name}.`);
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

export async function revokeVenueRole(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requireAdminRole("venue_admin");
    const { assignmentId } = formInput(revokeSchema, formData);
    const sql = getSql();
    const rows = (await sql`
      update venue_role_assignments
      set revoked_at = now(), revoked_by = ${actor.id}
      where id = ${assignmentId} and revoked_at is null
      returning venue_id, user_id, role
    `) as { venue_id: string; user_id: string; role: string }[];
    if (rows.length === 0) return fail("Already revoked or not found.");
    await recordAudit({
      actor,
      action: "venue_role.revoked",
      subjectType: "venue",
      subjectId: rows[0].venue_id,
      after: { assignmentId, userId: rows[0].user_id, role: rows[0].role },
    });
    revalidatePath(ADMIN_WALLOS_PATH);
    revalidatePath("/wall-manager");
    return ok("Access removed.");
  } catch (error) {
    return error instanceof PreconditionError ? fail(error.message) : fail("That didn't work. The error has been logged.");
  }
}

export type VenueRoleAssignment = {
  id: string;
  role: string;
  name: string | null;
  email: string;
  grantedAt: string;
};

/** Live grants on one venue, for the WallOS editor. Wall Network admins only. */
export async function listVenueRoleAssignments(venueId: string): Promise<VenueRoleAssignment[]> {
  return readSafely("listVenueRoleAssignments", [], async () => {
    await requireAdminRole("venue_admin");
    const sql = getSql();
    const rows = (await sql`
      select a.id, a.role, a.granted_at, u.name, u.email
      from venue_role_assignments a
      join "user" u on u.id = a.user_id
      where a.venue_id = ${venueId} and a.revoked_at is null
      order by a.role, a.granted_at
    `) as { id: string; role: string; granted_at: string | Date; name: string | null; email: string }[];
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      name: r.name,
      email: r.email,
      grantedAt: new Date(r.granted_at).toISOString(),
    }));
  });
}
