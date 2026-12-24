"use server";

import { revalidatePath } from "next/cache";

import { attempt, inTransaction, newId, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { getActor, hasAdminRole, NotAuthorisedError, requireAdminRole, requireAdminStepUp } from "@/features/physical-wall/authorize";
import { decideRoyaltyRequest, royaltyRequestSchema, royaltyReviewSchema } from "@/features/royalty/royalty";

const ADMIN_PAGE = "/physical-wall/admin/console/blockchain-admin/royalties";

/**
 * Change an artwork's royalty (0110). The artwork's artist, or a Blockchain
 * Admin. Per Bible §A2 an artist's change of rate within the 10% cap applies at
 * once; a change of receiver waits for a Blockchain Admin; a Blockchain Admin's
 * own change applies at once. One open request per artwork.
 */
export async function requestRoyaltyChange(raw: unknown): Promise<Result<{ id: string; status: "approved" | "pending" }>> {
  return attempt("requestRoyaltyChange", async () => {
    const input = parseInput(royaltyRequestSchema, raw);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const id = newId("roy");
    const isAdmin = await hasAdminRole(actor, "blockchain_admin");
    // Bible §106 step-up: a Blockchain Admin's change applies at once, receiver included.
    if (isAdmin) requireAdminStepUp(actor);
    let status: "approved" | "pending" = "pending";
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ userId: string }>(`select "userId" from artworks where id = $1 for update`, [input.artworkId]);
      const owner = rows[0]?.userId;
      if (!owner) throw new PreconditionError("Artwork not found");
      if (owner !== actor.id && !isAdmin) throw new PreconditionError("Artwork not found");
      const open = await client.query(`select 1 from artwork_royalty_requests where artwork_id = $1 and status = 'pending'`, [input.artworkId]);
      if ((open.rowCount ?? 0) > 0) throw new PreconditionError("This artwork already has a royalty request waiting for review.");
      const current = await client.query<{ royalty_bps: number; receiver_address: string | null }>(
        `select royalty_bps, receiver_address from artwork_royalties where artwork_id = $1`,
        [input.artworkId],
      );
      const before = current.rows[0] ?? null;
      const decision = decideRoyaltyRequest({
        actorIsBlockchainAdmin: isAdmin,
        requestedReceiver: input.receiverAddress,
        currentReceiver: before?.receiver_address,
      });
      // A rate-only change keeps the receiver already approved.
      const receiver = input.receiverAddress ?? before?.receiver_address ?? null;
      status = decision === "pending" ? "pending" : "approved";
      const note =
        decision === "auto_approved" ? "Approved automatically: the artist's rate change is within 10% (Bible §A2)." : decision === "applied_by_admin" ? "Set by a Blockchain Admin." : null;
      await client.query(
        `insert into artwork_royalty_requests (id, artwork_id, requested_by, royalty_bps, receiver_address, reason, status, reviewed_by, reviewed_at, review_note)
         values ($1, $2, $3, $4, $5, $6, $7, $8, case when $7 = 'pending' then null else now() end, $9)`,
        [id, input.artworkId, actor.id, input.royaltyBps, receiver, input.reason, status, decision === "applied_by_admin" ? actor.id : null, note],
      );
      if (status === "approved") {
        await client.query(
          `insert into artwork_royalties (artwork_id, royalty_bps, receiver_address, request_id)
           values ($1, $2, $3, $4)
           on conflict (artwork_id) do update set royalty_bps = excluded.royalty_bps, receiver_address = excluded.receiver_address,
             request_id = excluded.request_id, updated_at = now()`,
          [input.artworkId, input.royaltyBps, receiver, id],
        );
      }
      await recordAuditIn(client, {
        actor,
        action: decision === "pending" ? "royalty.requested" : decision === "auto_approved" ? "royalty.auto_approved" : "royalty.set_by_admin",
        subjectType: "artwork",
        subjectId: input.artworkId,
        before,
        after: { requestId: id, royaltyBps: input.royaltyBps, receiverAddress: receiver },
      });
    });
    revalidatePath(`/studio/artworks/${input.artworkId}/edit`);
    revalidatePath(ADMIN_PAGE);
    return { id, status };
  });
}

/**
 * Approve or reject a royalty request. Blockchain Admin only. Approving makes
 * it the artwork's royalty for its next on-chain registration; an artwork
 * already on chain also needs the Safe's setRoyalty call (shown on the page).
 */
export async function reviewRoyaltyRequest(raw: unknown): Promise<Result<null>> {
  return attempt("reviewRoyaltyRequest", async () => {
    const input = parseInput(royaltyReviewSchema, raw);
    const admin = await requireAdminRole("blockchain_admin");
    // Bible §106 step-up: approving a request can change who receives royalties.
    requireAdminStepUp(admin);
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ artwork_id: string; royalty_bps: number; receiver_address: string | null; status: string }>(
        `select artwork_id, royalty_bps, receiver_address, status from artwork_royalty_requests where id = $1 for update`,
        [input.id],
      );
      const req = rows[0];
      if (!req) throw new PreconditionError("We couldn't find that royalty request.");
      if (req.status !== "pending") throw new PreconditionError(`That request was already ${req.status}.`);
      const status = input.decision === "approve" ? "approved" : "rejected";
      await client.query(
        `update artwork_royalty_requests set status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 where id = $1`,
        [input.id, status, admin.id, input.note ?? null],
      );
      const before = await client.query<{ royalty_bps: number; receiver_address: string | null }>(
        `select royalty_bps, receiver_address from artwork_royalties where artwork_id = $1`,
        [req.artwork_id],
      );
      if (status === "approved") {
        await client.query(
          `insert into artwork_royalties (artwork_id, royalty_bps, receiver_address, request_id)
           values ($1, $2, $3, $4)
           on conflict (artwork_id) do update set royalty_bps = excluded.royalty_bps, receiver_address = excluded.receiver_address,
             request_id = excluded.request_id, updated_at = now()`,
          [req.artwork_id, req.royalty_bps, req.receiver_address, input.id],
        );
      }
      await recordAuditIn(client, {
        actor: admin,
        action: `royalty.${status}`,
        subjectType: "artwork",
        subjectId: req.artwork_id,
        before: before.rows[0] ?? null,
        after: { requestId: input.id, royaltyBps: req.royalty_bps, receiverAddress: req.receiver_address, note: input.note ?? null },
      });
    });
    revalidatePath(ADMIN_PAGE);
    return null;
  });
}
