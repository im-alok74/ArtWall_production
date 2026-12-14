"use server";

import { z } from "zod";

import { recordAudit } from "@/features/physical-wall/audit";
import { getActor, hasRole, requireAdminRole, requireRole } from "@/features/physical-wall/authorize";
import { notify } from "@/features/physical-wall/notifications";
import {
  type ActionState,
  attempt,
  fail,
  formInput,
  ok,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
  toActionError,
} from "@/features/physical-wall/actions/shared";
import {
  createSignedIdentityViewUrl,
  createUploadSignature,
  IDENTITY_DELIVERY_TYPE,
  IDENTITY_DOC_FOLDER,
  IMAGE_UPLOAD_FORMATS,
  type UploadSignature,
} from "@/lib/cloudinary";
import { getSql } from "@/lib/db";
import { limitRequest, retryIn } from "@/lib/rate-limit";

/**
 * SEC-2.08: a signed direct-upload for an identity document. Forces
 * `type: "authenticated"` (private delivery - never resolvable by public id
 * alone) via createUploadSignature's `type` option. Used by the studio's
 * identity panel, which then calls submitIdentityDocument with the result.
 */
export async function requestIdentityUploadSignature(): Promise<Result<UploadSignature>> {
  return attempt("requestIdentityUploadSignature", async () => {
    const actor = await requireRole("artist");
    // A signature is permission to write to our Cloudinary account.
    const limit = await limitRequest("identity-upload-signature", { limit: 5, windowMs: 10 * 60 * 1000 }, actor.id);
    if (!limit.ok) throw new PreconditionError(`Too many uploads. Try again in ${retryIn(limit)}.`);
    return createUploadSignature(IDENTITY_DOC_FOLDER, {
      allowedFormats: IMAGE_UPLOAD_FORMATS,
      type: IDENTITY_DELIVERY_TYPE,
    });
  });
}

/**
 * SEC-2.08: a short-lived signed URL to view one identity document.
 *
 * Gated to the verification's owner or an admin (the role that reviews
 * identity documents here - see requireRole("admin") in reviewIdentity
 * below; this codebase has no narrower "identity-review" role, so admin is
 * the gate, same as the review action itself). Every successful access is
 * audit-logged with the viewer and the verification, so "who looked at this
 * person's ID and when" is answerable later.
 */
export async function getIdentityDocumentUrl(
  verificationId: string
): Promise<Result<{ url: string }>> {
  return attempt("getIdentityDocumentUrl", async () => {
    const actor = await getActor();
    if (!actor) throw new PreconditionError("Sign in required.");

    const id = parseInput(z.string().min(1).max(64), verificationId);

    const sql = getSql();
    const rows = (await sql`
      select user_id, doc_cloudinary_id from pw_identity_verifications
      where id = ${id}
      limit 1
    `) as { user_id: string; doc_cloudinary_id: string }[];
    const verification = rows[0];
    if (!verification) throw new PreconditionError("Not found.");

    const isOwner = verification.user_id === actor.id;
    // Not found, not "forbidden" - same reasoning as requireRolePage: telling
    // a non-owner, non-admin caller that the row exists but they lack access
    // would confirm the id is real and someone's identity document is behind
    // it, for no benefit to them.
    if (!isOwner && !hasRole(actor, "admin")) throw new PreconditionError("Not found.");

    const url = await createSignedIdentityViewUrl(verification.doc_cloudinary_id);

    await recordAudit({
      actor,
      action: "identity.document-viewed",
      subjectType: "identity_verification",
      subjectId: verificationId,
      after: { viewerIsOwner: isOwner },
    });

    return { url };
  });
}

const ID_DOC_KINDS = ["government_id", "aadhaar", "pan", "passport", "driving_licence"] as const;
export type IdentityDocKind = (typeof ID_DOC_KINDS)[number];

/**
 * An artist submits an identity document for review (Bible §4: A0 -> A1).
 *
 * The browser has already uploaded the file straight to Cloudinary as a
 * private (`authenticated`) asset with the signature from
 * requestIdentityUploadSignature; this records the public id it got back so
 * the review queue at /physical-wall/admin/identity (compliance_admin) has
 * something to review. The public id is attacker-controlled input, so it must
 * sit inside the identity folder the server signs for. One pending submission
 * per artist (the table's partial unique index enforces it too); an approved
 * artist has nothing to submit.
 */
export async function submitIdentityDocument(raw: {
  publicId: string;
  docKind?: IdentityDocKind;
}): Promise<Result<{ id: string; status: "pending" }>> {
  return attempt("submitIdentityDocument", async () => {
    const actor = await requireRole("artist");
    const input = parseInput(
      z.object({
        publicId: z
          .string({ error: "Upload your document first." })
          .trim()
          .max(255)
          .refine(
            (v) => v.startsWith(`${IDENTITY_DOC_FOLDER}/`) && /^[A-Za-z0-9_\-/]+$/.test(v) && !v.includes(".."),
            "That upload isn't an ArtWall identity document. Upload it again."
          ),
        docKind: z.enum(ID_DOC_KINDS).default("government_id"),
      }),
      raw
    );

    const sql = getSql();
    const [user] = (await sql`
      select identity_verified from "user" where id = ${actor.id} limit 1
    `) as { identity_verified: boolean }[];
    if (user?.identity_verified) throw new PreconditionError("Your identity is already verified.");

    const pending = (await sql`
      select id from pw_identity_verifications where user_id = ${actor.id} and status = 'pending' limit 1
    `) as { id: string }[];
    if (pending.length > 0) throw new PreconditionError("Your document is already waiting for review.");

    const id = `idv_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    await sql`
      insert into pw_identity_verifications (id, user_id, doc_cloudinary_id, doc_kind, status)
      values (${id}, ${actor.id}, ${input.publicId}, ${input.docKind}, 'pending')
    `;
    await sql`update "user" set artist_verification_status = 'pending' where id = ${actor.id}`;

    await recordAudit({
      actor,
      action: "identity.submitted",
      subjectType: "identity_verification",
      subjectId: id,
      after: { docKind: input.docKind },
    });
    return { id, status: "pending" as const };
  });
}

export type MyIdentityStatus = {
  verified: boolean;
  latest: { status: "pending" | "approved" | "rejected"; reviewNote: string | null; createdAt: string } | null;
};

/** The signed-in artist's own verification state, for the studio panel. */
export async function getMyIdentityStatus(): Promise<MyIdentityStatus | null> {
  return readSafely("getMyIdentityStatus", null, async () => {
    const actor = await getActor();
    if (!actor) return null;
    const sql = getSql();
    const [user] = (await sql`
      select identity_verified from "user" where id = ${actor.id} limit 1
    `) as { identity_verified: boolean }[];
    const rows = (await sql`
      select status, review_note, created_at from pw_identity_verifications
      where user_id = ${actor.id}
      order by created_at desc
      limit 1
    `) as { status: "pending" | "approved" | "rejected"; review_note: string | null; created_at: string | Date }[];
    const row = rows[0];
    return {
      verified: Boolean(user?.identity_verified),
      latest: row
        ? { status: row.status, reviewNote: row.review_note, createdAt: new Date(row.created_at).toISOString() }
        : null,
    };
  });
}

export async function reviewIdentity(
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  try {
    // SEC-3.02: identity verification review maps directly onto the Bible's
    // compliance_admin role ("DPDP, KYC, identity verification review" per
    // admin_roles.description) — one of the clearest, highest-value proof
    // points for the new granular-role system, so it uses it instead of the
    // broad requireRole("admin") gate.
    const actor = await requireAdminRole("compliance_admin");
    const { verificationId, verdict, note } = formInput(
      z.object({
        verificationId: z.string({ error: "Which verification?" }).min(1, "Which verification?").max(64),
        verdict: z.enum(["approved", "rejected"], { error: "Approve or reject." }),
        note: z.string().trim().max(1000).default(""),
      }),
      formData
    );

    const sql = getSql();

    const rows = (await sql`
      update pw_identity_verifications
      set status = ${verdict}, reviewer_id = ${actor.id},
          review_note = ${note || null}, reviewed_at = now()
      where id = ${verificationId} and status = 'pending'
      returning user_id
    `) as { user_id: string }[];

    if (rows.length === 0) return fail("Already reviewed or not found.");

    const userId = rows[0].user_id;

    // DB-3.01: artist_verification_status mirrors the same review verdict
    // identity_verified already tracks — one write path, two columns.
    await sql`update "user" set artist_verification_status = ${verdict} where id = ${userId}`;
    if (verdict === "approved") {
      await sql`update "user" set identity_verified = true where id = ${userId}`;
    }

    const user = (await sql`
      select email, name from "user" where id = ${userId} limit 1
    `) as { email: string; name: string }[];

    if (user.length > 0) {
      const to = { userId, email: user[0].email };
      if (verdict === "approved") await notify("identity.approved", to, { name: user[0].name });
      else await notify("identity.rejected", to, { name: user[0].name, note: note || null });
    }

    await recordAudit({
      actor,
      action: `identity.${verdict}`,
      subjectType: "identity_verification",
      subjectId: verificationId,
      after: { userId, note: note || null },
    });

    return ok(verdict === "approved" ? "Verified — payouts unlocked." : "Rejected — artist notified.");
  } catch (error) {
    return toActionError("reviewIdentity", error);
  }
}

export async function listPendingVerifications() {
  return readSafely("listPendingVerifications", [], loadPendingVerifications);
}

// Staff only: this returns names, emails and identity-document ids, and an
// exported server action is callable by anyone who has its id. The admin page
// gates itself, but the action must not rely on that.
async function loadPendingVerifications() {
  await requireRole("staff");
  const sql = getSql();
  return (await sql`
    select v.id, v.user_id, v.doc_cloudinary_id, v.doc_kind, v.created_at,
           u.name, u.email
    from pw_identity_verifications v
    join "user" u on u.id = v.user_id
    where v.status = 'pending'
    order by v.created_at asc
    limit 50
  `) as {
    id: string;
    user_id: string;
    doc_cloudinary_id: string;
    doc_kind: string;
    created_at: string;
    name: string;
    email: string;
  }[];
}
