"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { giveAccountConsent } from "@/features/onboarding/actions";
import {
  SIGNUP_CONSENT_LABEL,
  SIGNUP_CONSENT_REQUIRED_MESSAGE,
} from "@/features/onboarding/signup-consent";
import { authClient } from "@/lib/auth-client";

/**
 * The account consent box on its own (Bible §121), for an account that signed
 * in without ever seeing it. Starts unticked, and the server action refuses
 * anything but an explicit true, so the box cannot be skipped.
 */
export function AccountConsentForm({
  next,
  noticeSummary,
}: {
  next?: string;
  noticeSummary: string;
}) {
  const router = useRouter();
  const [consented, setConsented] = useState(false);
  const [pending, setPending] = useState<"agree" | "leave" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function agree() {
    if (!consented) {
      setError(SIGNUP_CONSENT_REQUIRED_MESSAGE);
      return;
    }

    setPending("agree");
    setError(null);
    try {
      const result = await giveAccountConsent({ consent: consented, next });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.replace(result.data);
      router.refresh();
    } catch {
      setError("That didn't work. Please try again.");
    } finally {
      setPending(null);
    }
  }

  async function leave() {
    setPending("leave");
    try {
      await authClient.signOut();
    } finally {
      router.replace("/");
      router.refresh();
    }
  }

  return (
    <form action={agree} className="border-border flex w-full flex-col gap-4 border bg-white p-5 sm:p-6">
      <div className="border-border bg-secondary/50 border p-4">
        <p className="text-foreground text-xs leading-5">{noticeSummary}</p>
        <label className="text-foreground mt-3 flex items-start gap-2.5 text-xs leading-5">
          <input
            type="checkbox"
            name="consent_account"
            checked={consented}
            onChange={(event) => setConsented(event.target.checked)}
            disabled={pending !== null}
            required
            className="mt-0.5 size-4 shrink-0"
          />
          <span>{SIGNUP_CONSENT_LABEL}</span>
        </label>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm leading-6">
          {error}
        </p>
      )}

      <button
        className="bg-foreground inline-flex h-12 items-center justify-center px-5 text-sm font-medium text-white transition-colors hover:bg-[#2b3245] disabled:opacity-60"
        disabled={pending !== null}
      >
        {pending === "agree" ? "One moment…" : "Agree and continue"}
      </button>

      <button
        type="button"
        onClick={leave}
        disabled={pending !== null}
        className="text-muted-foreground hover:text-foreground self-center text-xs underline underline-offset-4 disabled:opacity-60"
      >
        {pending === "leave" ? "Signing you out…" : "Not now, sign me out"}
      </button>
    </form>
  );
}
