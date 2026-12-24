"use server";

import { revalidatePath } from "next/cache";

import { attempt, inTransaction, newId, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { getActor, NotAuthorisedError, requireAdminRole, requireAdminStepUp } from "@/features/physical-wall/authorize";
import { payWithdrawalSchema, rejectWithdrawalSchema, withdrawSchema } from "@/features/rang/rang";
import { ledgerWithdrawalPaid, moveRang } from "@/features/rang/store";

const WALLET_PAGE = "/wallet";
const FINANCE_PAGE = "/physical-wall/admin/console/finance-admin/rang-withdrawals";
const ALREADY_WAITING = "You already have a withdrawal waiting. You can ask for another once it is paid.";

/**
 * Ask to withdraw Rang to the bank. The amount leaves the balance at once (so it
 * cannot be spent twice) and comes back if Finance rejects the request. Only a
 * user whose identity is verified can withdraw, as with every payout.
 */
export async function requestRangWithdrawal(raw: unknown): Promise<Result<{ id: string }>> {
  return attempt("requestRangWithdrawal", async () => {
    const input = parseInput(withdrawSchema, raw);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const id = newId("rwd");
    await inTransaction(async (client) => {
      const idv = await client.query<{ identity_verified: boolean }>(`select identity_verified from "user" where id = $1`, [actor.id]);
      if (!idv.rows[0]?.identity_verified) throw new PreconditionError("Verify your identity first. Withdrawals go only to a verified person's bank account.");
      const open = await client.query(`select 1 from rang_withdrawals where user_id = $1 and status = 'requested'`, [actor.id]);
      if ((open.rowCount ?? 0) > 0) throw new PreconditionError(ALREADY_WAITING);
      await client.query(`insert into rang_accounts (user_id) values ($1) on conflict (user_id) do nothing`, [actor.id]);
      // The unique index on open requests settles a race between two simultaneous requests.
      const ins = await client.query(
        `insert into rang_withdrawals (id, user_id, amount_paise) values ($1, $2, $3)
         on conflict (user_id) where status = 'requested' do nothing`,
        [id, actor.id, input.amountPaise]
      );
      if ((ins.rowCount ?? 0) === 0) throw new PreconditionError(ALREADY_WAITING);
      await moveRang(client, actor.id, -input.amountPaise, "withdrawal", `withdrawal:${id}`, "Withdrawal to bank requested");
      await recordAuditIn(client, { actor, action: "rang.withdrawal_requested", subjectType: "rang_withdrawal", subjectId: id, after: { amountPaise: input.amountPaise } });
    });
    revalidatePath(WALLET_PAGE);
    revalidatePath(FINANCE_PAGE);
    return { id };
  });
}

/** Finance Admin: the withdrawal was paid to the earner's bank; record the bank reference. */
export async function payRangWithdrawal(raw: unknown): Promise<Result<null>> {
  return attempt("payRangWithdrawal", async () => {
    const input = parseInput(payWithdrawalSchema, raw);
    const admin = await requireAdminRole("finance_admin");
    // Bible §106 step-up: money leaves the platform.
    requireAdminStepUp(admin);
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ user_id: string; amount_paise: string; status: string }>(
        `select user_id, amount_paise, status from rang_withdrawals where id = $1 for update`,
        [input.withdrawalId]
      );
      const w = rows[0];
      if (!w) throw new PreconditionError("We couldn't find that withdrawal.");
      if (w.status !== "requested") throw new PreconditionError(`That withdrawal is already ${w.status}.`);
      const idv = await client.query<{ identity_verified: boolean }>(`select identity_verified from "user" where id = $1`, [w.user_id]);
      if (!idv.rows[0]?.identity_verified) throw new PreconditionError("The payee's identity is not verified, so they cannot be paid.");
      await client.query(`update rang_withdrawals set status = 'paid', utr = $2, decided_by = $3, decided_at = now() where id = $1`, [input.withdrawalId, input.utr, admin.id]);
      await ledgerWithdrawalPaid(client, input.withdrawalId, Number(w.amount_paise), admin.id);
      await recordAuditIn(client, { actor: admin, action: "rang.withdrawal_paid", subjectType: "rang_withdrawal", subjectId: input.withdrawalId, after: { utr: input.utr, amountPaise: Number(w.amount_paise) } });
    });
    revalidatePath(FINANCE_PAGE);
    return null;
  });
}

/** Finance Admin: turn a withdrawal down, with a reason; the Rang goes back to the wallet. */
export async function rejectRangWithdrawal(raw: unknown): Promise<Result<null>> {
  return attempt("rejectRangWithdrawal", async () => {
    const input = parseInput(rejectWithdrawalSchema, raw);
    const admin = await requireAdminRole("finance_admin");
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ user_id: string; amount_paise: string; status: string }>(
        `select user_id, amount_paise, status from rang_withdrawals where id = $1 for update`,
        [input.withdrawalId]
      );
      const w = rows[0];
      if (!w) throw new PreconditionError("We couldn't find that withdrawal.");
      if (w.status !== "requested") throw new PreconditionError(`That withdrawal is already ${w.status}.`);
      await client.query(`update rang_withdrawals set status = 'rejected', note = $2, decided_by = $3, decided_at = now() where id = $1`, [input.withdrawalId, input.note, admin.id]);
      await moveRang(client, w.user_id, Number(w.amount_paise), "withdrawal_reversed", `withdrawal:${input.withdrawalId}:reversed`, `Withdrawal returned: ${input.note}`);
      await recordAuditIn(client, { actor: admin, action: "rang.withdrawal_rejected", subjectType: "rang_withdrawal", subjectId: input.withdrawalId, after: { note: input.note } });
    });
    revalidatePath(FINANCE_PAGE);
    revalidatePath(WALLET_PAGE);
    return null;
  });
}
