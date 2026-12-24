"use server";

import { revalidatePath } from "next/cache";
import type { PoolClient } from "pg";
import { z } from "zod";

import { recordAuditIn } from "@/features/physical-wall/audit";
import {
  getActor,
  hasAdminRole,
  hasRole,
  hasVenueRole,
  NotAuthorisedError,
  type Actor,
} from "@/features/physical-wall/authorize";
import {
  type ActionState,
  attempt,
  fail,
  firstIssue,
  inTransaction,
  newId,
  ok,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";
import {
  CONDITION_GRADES,
  CONDITION_STAGES,
  parsePhotoPublicIds,
  photoIdsInConditionFolder,
} from "@/features/physical-wall/condition-report-options";
import { pool } from "@/lib/db/index";

/**
 * Condition reports (migration 0124, Bible §87, §69 invariant 8).
 *
 * A wall staff member records the state a work arrived in (before) and left
 * in (after), for a physical exhibition or a physical-wall booking. Rows are
 * append-only in the database: a mistake is corrected by filing another
 * report, never by editing one.
 *
 * Who may file: platform staff (the `staff` tier, which admins also pass), a
 * venue_admin, or the Wall Manager of the venue whose slot a physical
 * exhibition is on (Bible §13: venue-side staff act on their own venues).
 * Bookings are on the flat physical wall, which has no venue grant, so they
 * stay staff-only.
 */

const subjectSchema = z.object({
  subjectType: z.enum(["exhibition", "booking"], { error: "Is this for an exhibition or a booking?" }),
  subjectId: z.string({ error: "Which exhibition or booking?" }).trim().min(1, "Which exhibition or booking?").max(64),
});

const reportSchema = subjectSchema.extend({
  stage: z.enum(CONDITION_STAGES, { error: "Before or after?" }),
  grade: z.enum(CONDITION_GRADES, { error: "Pick a grade." }),
  notes: z.string().trim().max(4000).optional(),
  photoPublicIds: z.array(z.string().trim().min(1).max(300)).max(20, "At most 20 photos.").default([]),
  artworkId: z.string().trim().min(1).max(64).optional(),
});

export type ConditionReportView = {
  id: string;
  exhibitionId: string | null;
  bookingId: string | null;
  artworkId: string | null;
  artworkTitle: string | null;
  stage: string;
  grade: string;
  notes: string | null;
  photoPublicIds: string[];
  reporterName: string | null;
  createdAt: string;
};

type Subject = z.infer<typeof subjectSchema>;
/** Run a statement and get its rows, on the pool or inside a transaction. */
type Rows = <T>(text: string, params: unknown[]) => Promise<T[]>;

const onPool: Rows = async <T,>(text: string, params: unknown[]) => (await pool.query(text, params)).rows as T[];
const onClient =
  (client: PoolClient): Rows =>
  async <T,>(text: string, params: unknown[]) =>
    (await client.query(text, params)).rows as T[];

/** The venue a physical exhibition's slot is in, or null before it is matched. */
async function exhibitionVenue(run: Rows, exhibitionId: string): Promise<{ kind: string; venueId: string | null } | null> {
  const rows = await run<{ kind: string; venue_id: string | null }>(
    `select e.kind, b.venue_id
     from exhibitions e
     left join slots s on s.id = e.wall_slot_id
     left join walls w on w.id = s.wall_id
     left join rooms_zones z on z.id = w.room_zone_id
     left join floors f on f.id = z.floor_id
     left join buildings b on b.id = f.building_id
     where e.id = $1`,
    [exhibitionId]
  );
  return rows[0] ? { kind: rows[0].kind, venueId: rows[0].venue_id } : null;
}

async function authorizeFor(actor: Actor | null, run: Rows, subject: Subject): Promise<Actor> {
  if (!actor) throw new NotAuthorisedError("staff");
  if (hasRole(actor, "staff")) return actor;
  if (await hasAdminRole(actor, "venue_admin")) return actor;
  if (subject.subjectType === "exhibition") {
    const exh = await exhibitionVenue(run, subject.subjectId);
    if (exh?.venueId && (await hasVenueRole(actor, exh.venueId, "wall_manager"))) return actor;
  }
  throw new NotAuthorisedError("staff");
}

/** File one condition report. Returns its id. */
export async function fileConditionReport(raw: z.input<typeof reportSchema>): Promise<Result<string>> {
  return attempt("fileConditionReport", async () => {
    const input = parseInput(reportSchema, raw);
    if (input.grade === "damaged" && !input.notes) {
      throw new PreconditionError("Say what is damaged.");
    }
    if (!photoIdsInConditionFolder(input.photoPublicIds)) {
      throw new PreconditionError("Every photo must be a condition-report upload.");
    }

    const caller = await getActor();
    const id = await inTransaction(async (client) => {
      const run = onClient(client);
      const actor = await authorizeFor(caller, run, input);
      const artworkId = input.artworkId ?? null;

      if (input.subjectType === "exhibition") {
        const exh = await exhibitionVenue(run, input.subjectId);
        if (!exh) throw new PreconditionError("No such exhibition.");
        if (exh.kind !== "physical") {
          throw new PreconditionError("An online exhibition has no physical work to report on.");
        }
        if (artworkId) {
          const member = await client.query(
            `select 1 from exhibition_artworks where exhibition_id = $1 and artwork_id = $2`,
            [input.subjectId, artworkId]
          );
          if (!member.rowCount) throw new PreconditionError("That artwork is not in this exhibition.");
        }
      } else {
        const booking = await client.query(`select 1 from pw_bookings where id = $1`, [input.subjectId]);
        if (!booking.rowCount) throw new PreconditionError("No such booking.");
        if (artworkId) {
          const onBooking = await client.query(
            `select 1 from pw_booking_slots where booking_id = $1 and artwork_id = $2
             union all select 1 from pw_bookings where id = $1 and artwork_id = $2`,
            [input.subjectId, artworkId]
          );
          if (!onBooking.rowCount) throw new PreconditionError("That artwork is not on this booking.");
        }
      }

      const reportId = newId("cr");
      await client.query(
        `insert into condition_reports
           (id, exhibition_id, booking_id, artwork_id, stage, grade, notes, photo_public_ids, reporter_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)`,
        [
          reportId,
          input.subjectType === "exhibition" ? input.subjectId : null,
          input.subjectType === "booking" ? input.subjectId : null,
          artworkId,
          input.stage,
          input.grade,
          input.notes || null,
          input.photoPublicIds,
          actor.id,
        ]
      );
      await recordAuditIn(client, {
        actor,
        action: "condition.report-filed",
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        after: { reportId, stage: input.stage, grade: input.grade, artworkId, photos: input.photoPublicIds.length },
      });
      return reportId;
    });

    revalidatePath("/physical-wall/admin/exhibitions");
    revalidatePath("/physical-wall/admin/condition");
    return id;
  });
}

const reportColumns = `r.id, r.exhibition_id, r.booking_id, r.artwork_id, a.title as artwork_title, r.stage, r.grade,
  r.notes, r.photo_public_ids, u.name as reporter_name, r.created_at`;

type ReportRow = {
  id: string;
  exhibition_id: string | null;
  booking_id: string | null;
  artwork_id: string | null;
  artwork_title: string | null;
  stage: string;
  grade: string;
  notes: string | null;
  photo_public_ids: string[] | null;
  reporter_name: string | null;
  created_at: Date;
};

function toView(r: ReportRow): ConditionReportView {
  return {
    id: r.id,
    exhibitionId: r.exhibition_id,
    bookingId: r.booking_id,
    artworkId: r.artwork_id,
    artworkTitle: r.artwork_title,
    stage: r.stage,
    grade: r.grade,
    notes: r.notes,
    photoPublicIds: r.photo_public_ids ?? [],
    reporterName: r.reporter_name,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Every report on one exhibition or booking, newest first. Same access as filing. */
export async function listConditionReports(subjectType: string, subjectId: string): Promise<ConditionReportView[]> {
  return readSafely("listConditionReports", [], async () => {
    const subject = parseInput(subjectSchema, { subjectType, subjectId });
    await authorizeFor(await getActor(), onPool, subject);
    const column = subject.subjectType === "exhibition" ? "exhibition_id" : "booking_id";
    const { rows } = await pool.query<ReportRow>(
      `select ${reportColumns}
       from condition_reports r
       left join artworks a on a.id = r.artwork_id
       left join "user" u on u.id = r.reporter_id
       where r.${column} = $1
       order by r.created_at desc, r.id desc`,
      [subject.subjectId]
    );
    return rows.map(toView);
  });
}

const reportFormSchema = z.object({
  subjectType: z.string().optional(),
  subjectId: z.string().optional(),
  stage: z.string().optional(),
  grade: z.string().optional(),
  notes: z.string().optional(),
  photoPublicIds: z.string().optional(),
  artworkId: z.string().optional(),
});

/** Form adapter for useActionState. Photo ids arrive one per line or comma separated. */
export async function fileConditionReportForm(_previous: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const parsed = reportFormSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) return fail(firstIssue(parsed.error));
    // fileConditionReport decides what this caller may file; a signed-out
    // visitor is turned away before anything else runs.
    if (!(await getActor())) return fail("Sign in as wall staff to file a condition report.");
    const f = parsed.data;
    const result = await fileConditionReport({
      subjectType: f.subjectType as "exhibition" | "booking",
      subjectId: f.subjectId ?? "",
      stage: f.stage as "before" | "after",
      grade: f.grade as "excellent" | "good" | "fair" | "damaged",
      notes: f.notes?.trim() || undefined,
      photoPublicIds: parsePhotoPublicIds(f.photoPublicIds),
      artworkId: f.artworkId?.trim() || undefined,
    });
    return result.ok ? ok("Condition report filed.", result.data) : fail(result.error);
  } catch {
    return fail("That didn't work.");
  }
}
