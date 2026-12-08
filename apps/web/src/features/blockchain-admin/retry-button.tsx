"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { retryChainWrite } from "@/features/blockchain-admin/actions/chain";

export function RetryChainWriteButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() => {
          if (!window.confirm("Requeue this chain write? The worker will submit it again on its next run.")) return;
          start(async () => {
            const r = await retryChainWrite({ id });
            setError(r.ok ? null : r.error);
            if (r.ok) router.refresh();
          });
        }}
      >
        Retry
      </button>
      {error && <p role="alert" className="text-destructive mt-1 text-xs">{error}</p>}
    </div>
  );
}
