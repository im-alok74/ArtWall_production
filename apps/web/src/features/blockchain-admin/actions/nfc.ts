"use server";

import { revalidatePath } from "next/cache";

import { attempt, inTransaction, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { getKmsClient } from "@/lib/blockchain/kms";
import { expireCatalog } from "@/lib/catalog-cache";
import { getSql } from "@/lib/db";
import { replaceTagSchema, revokeTagSchema } from "@/features/art-tags/admin-logic";
import { replaceTagIn, revokeTagIn } from "@/features/art-tags/admin-store";

const NFC_ADMIN = "/physical-wall/admin/console/blockchain-admin/nfc";

function revalidateTagPages(tagIds: string[], paused: string[]) {
  revalidatePath(NFC_ADMIN);
  for (const id of tagIds) revalidatePath(`${NFC_ADMIN}/${id}`);
  revalidatePath("/studio/tags");
  if (paused.length === 0) return;
  expireCatalog();
  revalidatePath("/studio/exhibitions");
  for (const id of paused) revalidatePath(`/exhibitions/${id}`);
}

/**
 * Revoke a tag: it stops binding its work, scans of it show a revoked notice,
 * live physical shows of the work pause if nothing else binds it (rule 17),
 * and the revoke is a provenance event of its own (rules 15, 43).
 * Blockchain Admin (or Super Admin) only, with a typed reason, audited (rule 47).
 */
export async function revokeTag(raw: unknown): Promise<Result<{ paused: string[] }>> {
  return attempt("revokeTag", async () => {
    const input = parseInput(revokeTagSchema, raw);
    const admin = await requireAdminRole("blockchain_admin");
    const result = await inTransaction((client) => revokeTagIn(client, admin, input));
    revalidateTagPages([input.tagId], result.paused);
    return result;
  });
}

/**
 * Replace a damaged, lost or tampered chip with a new one (rule 15). The old
 * chip is retired for good; the Safe's replaceNfcTag call is queued with its
 * calldata when the chain holds the old hash. Blockchain Admin only, audited.
 */
export async function replaceTag(raw: unknown): Promise<Result<{ newTagId: string; safeActionId: string | null }>> {
  return attempt("replaceTag", async () => {
    const input = parseInput(replaceTagSchema, raw);
    const admin = await requireAdminRole("blockchain_admin");

    // The KMS call stays outside the transaction (as in createTag), so no row
    // lock waits on it. A taken UID is refused before any key is minted.
    const [taken] = await getSql().query(`select 1 from art_tags where lower(tag_uid) = $1 limit 1`, [input.newTagUid]);
    if (taken) throw new PreconditionError("That chip is already registered. A retired chip can never be used again.");
    const keyReference = await getKmsClient().provisionKeyReference(Buffer.from(input.newTagUid, "hex"));

    const result = await inTransaction((client) => replaceTagIn(client, admin, input, keyReference));
    if (result.bindConflict) {
      await alertAdmins(
        `chain.nfc-replace-conflict:${result.bindConflict.key}`,
        "A replacement NFC chip cannot be recorded on chain as queued",
        `Tag ${input.tagId} was replaced by ${result.newTagId}, but the chain already holds a different chip for this artwork, so the queued bind will fail. Check the artwork's chips on the Chain writes page; moving the chain to the new chip is the Safe's replaceNfcTag (rule 15).`,
      );
    }
    revalidateTagPages([input.tagId, result.newTagId], []);
    return { newTagId: result.newTagId, safeActionId: result.safeActionId };
  });
}
