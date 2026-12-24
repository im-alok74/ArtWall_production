"use server";

import { z } from "zod";

import {
  confidencesWithDefaults,
  halfLifeDaysSchema,
  signalConfidenceSchema,
  signalWeightsSchema,
  withDefaults,
  type SignalWeights,
} from "@/features/demand/weights";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import {
  attempt,
  inTransaction,
  newId,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";
import { pool } from "@/lib/db/index";

/**
 * Demand Engine weight versions (Bible §43: "Weights configurable").
 *
 * Analytics Admin owns the demand model; Super Admin passes every
 * `requireAdminRole` check anyway. Weights are internal figures (§44), so both
 * the read and the write sit behind the role, never on a public surface.
 */

export interface DemandWeightVersion {
  id: string;
  version: number;
  weights: SignalWeights;
  /** 0-1 per signal type (Bible §43 confidence, 0129). */
  confidences: SignalWeights;
  halfLifeDays: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  createdBy: string | null;
}

/** Every version, newest first. The first one with no `effectiveTo` is live. */
export async function listDemandWeightVersions(): Promise<DemandWeightVersion[]> {
  return readSafely("listDemandWeightVersions", [], async () => {
    await requireAdminRole("analytics_admin");
    const { rows } = await pool.query<{
      id: string;
      version: number;
      weights: unknown;
      confidences: unknown;
      half_life_days: number;
      effective_from: Date;
      effective_to: Date | null;
      note: string | null;
      created_by_name: string | null;
    }>(
      `select v.id, v.version, v.weights, v.confidences, v.half_life_days, v.effective_from, v.effective_to, v.note, u.name as created_by_name
       from demand_weight_versions v
       left join "user" u on u.id = v.created_by
       order by v.version desc
       limit 50`
    );
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      weights: withDefaults(r.weights),
      confidences: confidencesWithDefaults(r.confidences),
      halfLifeDays: r.half_life_days,
      effectiveFrom: r.effective_from.toISOString(),
      effectiveTo: r.effective_to ? r.effective_to.toISOString() : null,
      note: r.note,
      createdBy: r.created_by_name,
    }));
  });
}

const publishSchema = z.object({
  weights: signalWeightsSchema,
  confidences: signalConfidenceSchema,
  halfLifeDays: halfLifeDaysSchema,
  note: z.string().trim().max(500).optional(),
  justification: z.string().trim().min(5, "Write a justification (at least 5 characters).").max(500),
});

/**
 * Publish a new scoring policy version: weights, confidences and the
 * recency half-life together (Bible §43). The open version is closed and the new one
 * opened in the same transaction, so there is never a moment with no live
 * weights or with two. Audited with the before and after tables.
 *
 * The new weights apply from the next aggregation run; nothing is re-scored
 * here.
 */
export async function publishDemandWeights(
  raw: z.input<typeof publishSchema>
): Promise<Result<{ id: string; version: number }>> {
  return attempt("publishDemandWeights", async () => {
    const actor = await requireAdminRole("analytics_admin");
    const input = parseInput(publishSchema, raw);
    const id = newId("dwv");

    const version = await inTransaction(async (client) => {
      const { rows: open } = await client.query<{
        id: string;
        version: number;
        weights: unknown;
        confidences: unknown;
        half_life_days: number;
      }>(
        "select id, version, weights, confidences, half_life_days from demand_weight_versions where effective_to is null for update"
      );
      const current = open[0] ?? null;
      const before = current
        ? {
            weights: withDefaults(current.weights),
            confidences: confidencesWithDefaults(current.confidences),
            halfLifeDays: current.half_life_days,
          }
        : null;
      if (
        before &&
        sameTable(before.weights, input.weights) &&
        sameTable(before.confidences, input.confidences) &&
        before.halfLifeDays === input.halfLifeDays
      ) {
        throw new PreconditionError("This is the scoring policy already in use. Change at least one value before publishing.");
      }

      const { rows: top } = await client.query<{ next: number }>(
        "select coalesce(max(version), 0) + 1 as next from demand_weight_versions"
      );
      const next = top[0].next;

      if (current) {
        await client.query("update demand_weight_versions set effective_to = now() where id = $1", [current.id]);
      }
      await client.query(
        `insert into demand_weight_versions (id, version, weights, confidences, half_life_days, note, created_by)
         values ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7)`,
        [
          id,
          next,
          JSON.stringify(input.weights),
          JSON.stringify(input.confidences),
          input.halfLifeDays,
          input.note || null,
          actor.id,
        ]
      );
      await recordAuditIn(client, {
        actor,
        action: "demand.weights.publish",
        subjectType: "demand_weight_version",
        subjectId: id,
        before: current && before ? { id: current.id, version: current.version, ...before } : null,
        after: {
          id,
          version: next,
          weights: input.weights,
          confidences: input.confidences,
          halfLifeDays: input.halfLifeDays,
        },
        justification: input.justification,
      });
      return next;
    });

    return { id, version };
  });
}

function sameTable(a: SignalWeights, b: SignalWeights): boolean {
  return (Object.keys(a) as (keyof SignalWeights)[]).every((k) => a[k] === b[k]);
}
