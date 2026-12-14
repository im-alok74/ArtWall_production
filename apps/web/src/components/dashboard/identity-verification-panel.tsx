"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import {
  requestIdentityUploadSignature,
  submitIdentityDocument,
  type IdentityDocKind,
  type MyIdentityStatus,
} from "@/features/physical-wall/actions/identity";
import { compressImage, uploadToCloudinary } from "@/features/upload/compress";

const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 15 * 1024 * 1024;

const KIND_LABELS: Record<IdentityDocKind, string> = {
  aadhaar: "Aadhaar",
  pan: "PAN card",
  passport: "Passport",
  driving_licence: "Driving licence",
  government_id: "Other government ID",
};

/**
 * Artist identity verification (Bible §4, A0 -> A1). The document goes
 * straight from the browser to Cloudinary as a private asset; only its id is
 * sent to us, and compliance staff review it at /physical-wall/admin/identity.
 */
export function IdentityVerificationPanel({ status }: { status: MyIdentityStatus | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<IdentityDocKind>("aadhaar");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!status) {
    return <p className="text-sm text-zinc-500">Identity verification isn’t available right now.</p>;
  }
  if (status.verified) {
    return <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">Your identity is verified.</p>;
  }
  if (status.latest?.status === "pending") {
    return (
      <p className="text-sm text-zinc-600 dark:text-zinc-300">
        Your document is with our team for review. We’ll email you when it’s done.
      </p>
    );
  }

  function submit(file: File | undefined) {
    setError(null);
    setMessage(null);
    if (!file) return setError("Choose a photo of your document.");
    if (!ACCEPTED.includes(file.type)) return setError("Use a JPG, PNG or WebP photo.");
    if (file.size > MAX_BYTES) return setError("That photo is over 15 MB.");
    start(async () => {
      try {
        setMessage("Uploading privately…");
        const compressed = await compressImage(file);
        const signature = await requestIdentityUploadSignature();
        if (!signature.ok) throw new Error(signature.error);
        const asset = await uploadToCloudinary(compressed, signature.data);
        const result = await submitIdentityDocument({ publicId: asset.publicId, docKind: kind });
        if (!result.ok) throw new Error(result.error);
        setMessage("Sent for review.");
        router.refresh();
      } catch (e) {
        setMessage(null);
        setError(e instanceof Error && e.message ? e.message : "That upload didn't work.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {status.latest?.status === "rejected" && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
          Your last document wasn’t accepted
          {status.latest.reviewNote ? `: ${status.latest.reviewNote}` : "."} You can send a new one.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          Document
          <select
            className="studio-input"
            value={kind}
            onChange={(e) => setKind(e.target.value as IdentityDocKind)}
            disabled={pending}
          >
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          Photo of the document
          <input ref={input} type="file" accept={ACCEPTED.join(",")} disabled={pending} className="text-sm" />
        </label>
        <button
          type="button"
          className="studio-button"
          disabled={pending}
          onClick={() => submit(input.current?.files?.[0])}
        >
          {pending ? "Sending…" : "Send for review"}
        </button>
      </div>
      <p className="text-xs text-zinc-500">
        Only ArtWall’s verification team can see this file. It is never shown on your profile.
      </p>
      {message && <p className="text-sm text-zinc-600 dark:text-zinc-300">{message}</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
