"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { archiveArtwork, unarchiveArtwork } from "@/app/actions/artworks";

export function ArchiveArtworkButton({ id, archived }: { id: string; archived: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run() {
    if (!archived && !window.confirm("Archive this work? It leaves the site and the marketplace; its certificate, tag and history are kept.")) return;
    setError(null);
    start(async () => {
      try {
        const result = archived ? await unarchiveArtwork(id) : await archiveArtwork(id);
        if (!result.ok) setError(result.message);
        else router.refresh();
      } catch {
        setError("That could not be saved just now.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <button type="button" disabled={pending} onClick={run} className="text-studio-ink inline-flex min-h-11 items-center text-sm underline">
        {pending ? "Saving…" : archived ? "Restore as a private draft" : "Archive"}
      </button>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
