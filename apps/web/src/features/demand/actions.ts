"use server";

import { z } from "zod";

import { features } from "@/config/site";
import { readSaleSwitch } from "@/features/demand/sale-switch";
import {
  DEFAULT_THRESHOLD_ID,
  deleteThresholdSchema,
  saleSwitchSchema,
  saveThresholdSchema,
} from "@/features/demand/thresholds";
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

/* ── Demand-triggered sale: thresholds and the switch (Patent Cluster 2) ────
 * Same owner as the weights: the Analytics Admin (Super Admin passes too).
 * Thresholds are internal figures (§44), so the reads sit behind the role as
 * well as the writes. Every write is audited with its before and after.
 */

export interface DemandThresholdRow {
  id: string;
  venueId: string | null;
  venueName: string | null;
  artForm: string | null;
  threshold: number;
  note: string | null;
  updatedAt: string;
}

export interface DemandThresholdSettings {
  thresholds: DemandThresholdRow[];
  /** Venues to scope a new threshold to. */
  venues: { id: string; name: string }[];
  /** demand_sale_settings (0131), the admin switch. */
  switchOn: boolean;
  switchChangedAt: string | null;
  /** DEMAND_TRIGGERED_SALE_ENABLED. Sales trigger only when this and the switch are both on. */
  deploymentGateOn: boolean;
}

const NO_SETTINGS: DemandThresholdSettings = {
  thresholds: [],
  venues: [],
  switchOn: false,
  switchChangedAt: null,
  deploymentGateOn: false,
};

/** Every threshold, most specific scope first, with the switch state. */
export async function getDemandThresholdSettings(): Promise<DemandThresholdSettings> {
  return readSafely("getDemandThresholdSettings", NO_SETTINGS, async () => {
    await requireAdminRole("analytics_admin");
    const [{ rows: thresholds }, { rows: venues }, saleSwitch] = await Promise.all([
      pool.query<{
        id: string;
        venue_id: string | null;
        venue_name: string | null;
        art_form: string | null;
        threshold: number;
        note: string | null;
        updated_at: Date;
      }>(
        `select t.id, t.venue_id, v.name as venue_name, t.art_form, t.threshold, t.note, t.updated_at
         from demand_thresholds t
         left join venues v on v.id = t.venue_id
         order by (t.venue_id is not null) desc, (t.art_form is not null) desc, v.name nulls last, t.art_form nulls last`
      ),
      pool.query<{ id: string; name: string }>(`select id, name from venues order by name limit 500`),
      readSaleSwitch(),
    ]);
    return {
      thresholds: thresholds.map((r) => ({
        id: r.id,
        venueId: r.venue_id,
        venueName: r.venue_name,
        artForm: r.art_form,
        threshold: r.threshold,
        note: r.note,
        updatedAt: r.updated_at.toISOString(),
      })),
      venues,
      switchOn: saleSwitch.enabled,
      switchChangedAt: saleSwitch.changedAt ? saleSwitch.changedAt.toISOString() : null,
      deploymentGateOn: features.demandTriggeredSale,
    };
  });
}

/**
 * Set the threshold for one scope (venue, art form, both, or the platform
 * default). Updates the scope's row if it has one, otherwise adds it. A new
 * threshold applies from the next aggregation run; a sale that has already
 * opened stays open even if the threshold is raised above its score.
 */
export async function saveDemandThreshold(raw: unknown): Promise<Result<{ id: string; created: boolean }>> {
  return attempt("saveDemandThreshold", async () => {
    const actor = await requireAdminRole("analytics_admin");
    const input = parseInput(saveThresholdSchema, raw);
    const note = input.note || null;

    return inTransaction(async (client) => {
      if (input.venueId) {
        const { rows: venue } = await client.query(`select 1 from venues where id = $1`, [input.venueId]);
        if (venue.length === 0) throw new PreconditionError("That venue does not exist.");
      }
      const { rows } = await client.query<{ id: string; threshold: number; note: string | null }>(
        `select id, threshold, note from demand_thresholds
         where coalesce(venue_id, '') = coalesce($1, '') and lower(coalesce(art_form, '')) = lower(coalesce($2, ''))
         for update`,
        [input.venueId, input.artForm]
      );
      const current = rows[0] ?? null;
      const scope = { venueId: input.venueId, artForm: input.artForm };

      if (current) {
        if (current.threshold === input.threshold && (current.note ?? null) === note) {
          throw new PreconditionError("That is the threshold already set for this scope.");
        }
        await client.query(`update demand_thresholds set threshold = $2, note = $3, updated_at = now() where id = $1`, [
          current.id,
          input.threshold,
          note,
        ]);
        await recordAuditIn(client, {
          actor,
          action: "demand.threshold.update",
          subjectType: "demand_threshold",
          subjectId: current.id,
          before: { ...scope, threshold: current.threshold, note: current.note },
          after: { ...scope, threshold: input.threshold, note },
          justification: input.justification,
        });
        return { id: current.id, created: false };
      }

      const id = newId("dth");
      await client.query(
        `insert into demand_thresholds (id, venue_id, art_form, threshold, note, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [id, input.venueId, input.artForm, input.threshold, note, actor.id]
      );
      await recordAuditIn(client, {
        actor,
        action: "demand.threshold.create",
        subjectType: "demand_threshold",
        subjectId: id,
        before: null,
        after: { ...scope, threshold: input.threshold, note },
        justification: input.justification,
      });
      return { id, created: true };
    });
  });
}

/**
 * Remove a venue or art-form threshold, so that scope falls back to the next
 * one up. The platform default is never removed: without it a work with no
 * specific row would have no threshold at all.
 */
export async function deleteDemandThreshold(raw: unknown): Promise<Result<null>> {
  return attempt("deleteDemandThreshold", async () => {
    const actor = await requireAdminRole("analytics_admin");
    const input = parseInput(deleteThresholdSchema, raw);
    if (input.id === DEFAULT_THRESHOLD_ID) {
      throw new PreconditionError("The platform default cannot be removed. Change its value instead.");
    }

    await inTransaction(async (client) => {
      const { rows } = await client.query<{
        id: string;
        venue_id: string | null;
        art_form: string | null;
        threshold: number;
        note: string | null;
      }>(`delete from demand_thresholds where id = $1 returning id, venue_id, art_form, threshold, note`, [input.id]);
      const gone = rows[0];
      if (!gone) throw new PreconditionError("That threshold no longer exists. Reload the page.");
      await recordAuditIn(client, {
        actor,
        action: "demand.threshold.delete",
        subjectType: "demand_threshold",
        subjectId: gone.id,
        before: { venueId: gone.venue_id, artForm: gone.art_form, threshold: gone.threshold, note: gone.note },
        after: null,
        justification: input.justification,
      });
    });
    return null;
  });
}

/**
 * Turn the demand-triggered sale on or off (0131). On only takes effect where
 * the deployment gate is on too. Off stops new triggers from the next run;
 * works already opened for sale stay open.
 */
export async function setDemandTriggeredSale(raw: unknown): Promise<Result<{ enabled: boolean }>> {
  return attempt("setDemandTriggeredSale", async () => {
    const actor = await requireAdminRole("analytics_admin");
    const input = parseInput(saleSwitchSchema, raw);

    await inTransaction(async (client) => {
      const { rows } = await client.query<{ triggered_sale_enabled: boolean }>(
        `select triggered_sale_enabled from demand_sale_settings where id = 1 for update`
      );
      const before = rows[0]?.triggered_sale_enabled ?? false;
      if (before === input.enabled) {
        throw new PreconditionError(
          input.enabled ? "The demand-triggered sale is already on." : "The demand-triggered sale is already off."
        );
      }
      await client.query(
        `insert into demand_sale_settings (id, triggered_sale_enabled, changed_by, changed_at) values (1, $1, $2, now())
         on conflict (id) do update set triggered_sale_enabled = excluded.triggered_sale_enabled,
           changed_by = excluded.changed_by, changed_at = now()`,
        [input.enabled, actor.id]
      );
      await recordAuditIn(client, {
        actor,
        action: input.enabled ? "demand.triggered_sale.enabled" : "demand.triggered_sale.disabled",
        subjectType: "demand_sale_settings",
        subjectId: "1",
        before: { enabled: before },
        after: { enabled: input.enabled, deploymentGateOn: features.demandTriggeredSale },
        justification: input.justification,
      });
    });
    return { enabled: input.enabled };
  });
}
