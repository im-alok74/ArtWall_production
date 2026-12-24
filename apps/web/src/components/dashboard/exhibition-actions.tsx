"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  addArtworkToExhibition,
  createExhibition,
  endExhibition,
  publishExhibition,
} from "@/features/exhibitions/actions";
import { requestExhibitionResume, submitExhibitionForReview, withdrawExhibition } from "@/features/exhibitions/review";
import type { Decision } from "@/features/policy/engine";
import { REASON_COPY } from "@/features/policy/reason-codes";

function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, fallback: string) => {
    setError(null);
    start(async () => {
      try {
        const result = await fn();
        if (!result.ok) return setError(result.error || fallback);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error && e.message ? e.message : fallback);
      }
    });
  };
  return { pending, error, run };
}

export function CreateExhibitionForm() {
  const { pending, error, run } = useAction();
  return (
    <form
      className="studio-card flex flex-wrap items-end gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const form = e.currentTarget;
        run(async () => {
          const result = await createExhibition({
            title: String(f.get("title")),
            venue: String(f.get("venue") || "") || undefined,
            startDate: String(f.get("startDate") || "") || undefined,
            endDate: String(f.get("endDate") || "") || undefined,
            kind: f.get("kind") === "virtual" ? "virtual" : "physical",
          });
          if (result.ok) form.reset();
          return result;
        }, "Could not create the exhibition.");
      }}
    >
      <input
        name="title"
        required
        maxLength={160}
        placeholder="Exhibition title"
        aria-label="Exhibition title"
        className="studio-input min-w-48 flex-1"
      />
      {/* Without a choice every show was physical, so publishing always needed
          a bound tag and on-chain provenance (Bible rules 17-18). An online
          show occupies no wall and does not need them. */}
      <label className="text-studio-muted flex flex-col gap-1 text-xs">
        Kind
        <select name="kind" defaultValue="physical" className="studio-input">
          <option value="physical">On a physical wall</option>
          <option value="virtual">Online (virtual)</option>
        </select>
      </label>
      <input
        name="venue"
        placeholder="Venue (optional)"
        aria-label="Venue"
        className="studio-input min-w-40 flex-1"
      />
      {/* Visible labels: two bare date fields side by side gave no clue which
          was which, and the aria-label only reached screen readers. */}
      <label className="text-studio-muted flex flex-col gap-1 text-xs">
        Opens
        <input name="startDate" type="date" className="studio-input" />
      </label>
      <label className="text-studio-muted flex flex-col gap-1 text-xs">
        Closes
        <input name="endDate" type="date" className="studio-input" />
      </label>
      <button className="studio-button" disabled={pending}>
        {pending ? "Creating…" : "Create exhibition"}
      </button>
      {error && (
        <p role="alert" className="w-full text-sm text-red-600">
          {error}
        </p>
      )}
    </form>
  );
}

export function ExhibitionControls({
  exhibitionId,
  status,
  kind,
  artworks,
  memberArtworks = [],
  eligibility = {},
}: {
  exhibitionId: string;
  status: string;
  /** An online (virtual) show publishes directly; a physical one goes live
   *  only through venue review and a wall slot. */
  kind: string;
  /** The artist's works not yet in this exhibition. */
  artworks: { id: string; title: string }[];
  /** Works already added to this exhibition. */
  memberArtworks?: { id: string; title: string }[];
  /** FE-3.05/3.11: the real `canExhibit` decision per member artwork, fetched
   *  from the server — never computed here. */
  eligibility?: Record<string, Decision>;
}) {
  const { pending, error, run } = useAction();
  const [artworkId, setArtworkId] = useState("");
  const notEligible = memberArtworks.filter((a) => eligibility[a.id] && !eligibility[a.id].allow);
  return (
    <div className="mt-4 flex flex-col gap-3">
      {/* FE-3.05/3.11: why an artwork isn't exhibitable yet (binding missing,
          provenance missing), from the real PolicyEngine reason codes. */}
      {notEligible.length > 0 && (
        <div className="border-studio-border rounded-xl border border-dashed p-3">
          <p className="text-studio-muted text-xs font-medium">
            Not eligible to exhibit yet
          </p>
          <ul className="text-studio-muted mt-1.5 flex flex-col gap-1 text-xs">
            {notEligible.map((a) => (
              <li key={a.id}>
                <span className="font-medium">{a.title}</span>:{" "}
                {eligibility[a.id].reasons.map((r) => REASON_COPY[r]).join(" ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* With nothing addable the picker used to vanish with no explanation,
          which reads as a missing feature rather than an empty library. */}
      {artworks.length === 0 && (
        <p className="text-studio-muted text-xs">
          No works available to add.{" "}
          <Link href="/studio/artworks/new" className="text-studio-ink underline underline-offset-4">
            Add an artwork
          </Link>{" "}
          first, or every work you have is already in this exhibition.
        </p>
      )}
      {artworks.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Add an artwork"
            className="studio-input flex-1"
            value={artworkId}
            onChange={(e) => setArtworkId(e.target.value)}
          >
            <option value="">Add an artwork…</option>
            {artworks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="border-studio-border text-studio-ink rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-60"
            disabled={pending || !artworkId}
            onClick={() =>
              run(async () => {
                const result = await addArtworkToExhibition(exhibitionId, artworkId);
                if (result.ok) setArtworkId("");
                return result;
              }, "Could not add that artwork.")
            }
          >
            Add
          </button>
        </div>
      )}
      {status === "draft" && kind === "virtual" && (
        <button
          type="button"
          className="studio-button self-start"
          disabled={pending || notEligible.length > 0}
          title={
            notEligible.length > 0
              ? "Resolve the eligibility issues above before publishing."
              : undefined
          }
          onClick={() =>
            run(() => publishExhibition(exhibitionId), "Could not publish.")
          }
        >
          {pending ? "Working…" : "Publish"}
        </button>
      )}
      {kind !== "virtual" && (status === "draft" || status === "changes_requested") && (
        <button
          type="button"
          className="border-studio-border text-studio-ink self-start rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-60"
          disabled={pending || notEligible.length > 0}
          title="A venue show goes to ArtWall's curators, who place it on a wall slot."
          onClick={() => run(() => submitExhibitionForReview(exhibitionId), "Could not submit.")}
        >
          {pending ? "Working…" : status === "changes_requested" ? "Resubmit for review" : "Submit for venue review"}
        </button>
      )}
      {status === "submitted" && (
        <button
          type="button"
          className="text-studio-muted self-start text-xs underline underline-offset-4"
          disabled={pending}
          onClick={() => run(() => withdrawExhibition(exhibitionId), "Could not withdraw.")}
        >
          Withdraw submission
        </button>
      )}
      {status === "paused" && kind !== "virtual" && (
        <button
          type="button"
          className="border-studio-border text-studio-ink self-start rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-60"
          disabled={pending}
          title="Once the binding or chain record is fixed, ArtWall's curators check the show before it goes live again."
          onClick={() => run(() => requestExhibitionResume(exhibitionId), "Could not ask to go live again.")}
        >
          {pending ? "Working…" : "Ask to go live again"}
        </button>
      )}
      {status === "review" && (
        <p className="text-studio-muted text-sm">Waiting for ArtWall&rsquo;s curators to put it live again.</p>
      )}
      {(status === "published" || status === "paused" || status === "review") && (
        <button
          type="button"
          className="border-studio-border text-studio-ink self-start rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-60"
          disabled={pending}
          onClick={() => {
            if (!window.confirm("End this exhibition? Its works come off display and can be sold again.")) return;
            run(() => endExhibition(exhibitionId), "Could not end the exhibition.");
          }}
        >
          {pending ? "Working…" : "End exhibition"}
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
