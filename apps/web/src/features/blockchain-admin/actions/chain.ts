"use server";

import { z } from "zod";

import { attempt, inTransaction, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";

const target = z.object({ id: z.string().min(1).max(64) });

/**
 * Requeue a dead chain write. Only `dead` rows qualify: a pending or submitted one is
 * the worker's to move. Re-submission is safe because the contract answers an id it
 * already has with its own "already recorded" error, which the worker treats as success.
 * The old error is kept in the audit entry, since the row's last_error is cleared.
 */
export async function retryChainWrite(raw: unknown): Promise<Result<null>> {
  return attempt("retryChainWrite", async () => {
    const input = parseInput(target, raw);
    const admin = await requireAdminRole("blockchain_admin");
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ status: string; attempts: number; kind: string; last_error: string | null }>(
        `select status, attempts, kind, last_error from chain_outbox where id = $1 for update`,
        [input.id],
      );
      const row = rows[0];
      if (!row) throw new PreconditionError("We couldn't find that chain write.");
      if (row.status !== "dead") throw new PreconditionError(`That write is ${row.status}, not dead. Only dead writes can be retried.`);
      await client.query(
        `update chain_outbox set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_at = null,
           tx_hash = null, submitted_at = null, last_error = null, updated_at = now() where id = $1`,
        [input.id],
      );
      await recordAuditIn(client, {
        actor: admin,
        action: "chain_outbox.retried",
        subjectType: "chain_outbox",
        subjectId: input.id,
        before: { status: "dead", attempts: row.attempts, kind: row.kind, lastError: row.last_error },
        after: { status: "pending" },
      });
    });
    return null;
  });
}
