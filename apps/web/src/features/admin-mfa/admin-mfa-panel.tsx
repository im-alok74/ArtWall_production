"use client";

import { useEffect, useState } from "react";

import { createClient } from "@/lib/supabase/client";

type Phase =
  | { kind: "loading" }
  | { kind: "none" } // no verified factor yet
  | { kind: "enrolling"; factorId: string; qrCode: string; secret: string }
  | { kind: "challenge"; factorId: string } // a factor exists, this session is aal1
  | { kind: "done"; factorId: string }; // this session is aal2

/**
 * Bible §106: enrol a TOTP authenticator, or enter a code from one, through
 * Supabase Auth MFA. The browser client talks to Supabase directly (enroll,
 * challenge, verify are MFA endpoints, not a password submission), and a
 * successful verify upgrades the session cookie to aal2, which the server
 * reads from the verified JWT on the next request.
 *
 * `next` has already been checked by the server page (safeAdminNext).
 *
 * `fresh` asks for a new code even when the session is already aal2: the
 * step-up check for sensitive admin actions (step-up.ts) wants a code from
 * the last few minutes, and verifying again moves that time forward.
 */
export function AdminMfaPanel({ next, mode, fresh = false }: { next: string; mode: "step-up" | "manage"; fresh?: boolean }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const supabase = createClient();
      const [{ data: factors, error: listError }, { data: level }] = await Promise.all([
        supabase.auth.mfa.listFactors(),
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (!live) return;
      if (listError) {
        setError("Could not read your sign-in methods. Reload the page to try again.");
        setPhase({ kind: "none" });
        return;
      }
      const verified = (factors?.all ?? []).find((f) => f.factor_type === "totp" && f.status === "verified");
      if (!verified) setPhase({ kind: "none" });
      else if (level?.currentLevel === "aal2" && !fresh) setPhase({ kind: "done", factorId: verified.id });
      else setPhase({ kind: "challenge", factorId: verified.id });
    })();
    return () => {
      live = false;
    };
  }, [fresh]);

  async function startEnrol() {
    setBusy(true);
    setError(null);
    const supabase = createClient();
    // A half-finished enrolment from an earlier visit blocks a new one with the
    // same name, and can never be used anyway: clear it first.
    const { data: factors } = await supabase.auth.mfa.listFactors();
    for (const stale of (factors?.all ?? []).filter((f) => f.factor_type === "totp" && f.status !== "verified")) {
      await supabase.auth.mfa.unenroll({ factorId: stale.id });
    }
    const { data, error: enrolError } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "ArtWall admin",
    });
    setBusy(false);
    if (enrolError || !data) {
      setError("Could not start the set-up. Try again in a moment.");
      return;
    }
    setPhase({ kind: "enrolling", factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
  }

  async function verify(factorId: string) {
    const trimmed = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(trimmed)) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId });
    if (challengeError || !challenge) {
      setBusy(false);
      setError("Could not start the check. Try again.");
      return;
    }
    const { error: verifyError } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code: trimmed });
    setBusy(false);
    if (verifyError) {
      setError("That code did not match. Codes change every 30 seconds; try the current one.");
      setCode("");
      return;
    }
    setCode("");
    if (mode === "step-up") {
      // A full navigation, so the server reads the upgraded session cookie.
      window.location.assign(next);
    } else {
      setPhase({ kind: "done", factorId });
    }
  }

  const codeField = (factorId: string, label: string) => (
    <form
      className="flex max-w-xs flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void verify(factorId);
      }}
    >
      <label htmlFor="mfa-code" className="text-label text-ink-muted tracking-wider uppercase">
        {label}
      </label>
      <input
        id="mfa-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]*"
        maxLength={7}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        className="border-hairline-strong bg-wall-paper focus:border-ink h-11 w-full rounded-md border px-3 text-lg tracking-[0.3em] focus:outline-none"
        required
      />
      <button
        type="submit"
        disabled={busy}
        className="bg-ember text-wall-paper hover:bg-ember-glow inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy ? "Checking…" : "Verify"}
      </button>
    </form>
  );

  return (
    <section aria-labelledby="mfa-heading" className="flex max-w-xl flex-col gap-5">
      <div>
        <h2 id="mfa-heading" className="font-heading text-section">
          Two-factor sign-in
        </h2>
        <p className="text-ink-muted mt-1 text-sm leading-6">
          Admin access needs a second step: a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and the like) on your phone.
        </p>
      </div>

      {phase.kind === "loading" && <p className="text-ink-muted text-sm">Checking your sign-in methods…</p>}

      {phase.kind === "none" && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">You have not set up an authenticator yet.</p>
          <button
            type="button"
            onClick={() => void startEnrol()}
            disabled={busy}
            className="self-start bg-ember text-wall-paper hover:bg-ember-glow inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Starting…" : "Set up an authenticator"}
          </button>
        </div>
      )}

      {phase.kind === "enrolling" && (
        <div className="flex flex-col gap-4">
          <p className="text-sm leading-6">
            Scan this code with your authenticator app, then enter the 6-digit code it shows. If you cannot scan, type the key below into the app instead.
          </p>
          {/* Supabase returns the QR code as an SVG data URL. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={phase.qrCode} alt="QR code to add ArtWall to your authenticator app" className="size-48 rounded-md bg-white p-2" />
          <p className="text-ink-muted font-mono text-xs break-all">{phase.secret}</p>
          {codeField(phase.factorId, "Code from the app")}
        </div>
      )}

      {phase.kind === "challenge" && codeField(phase.factorId, "Code from your authenticator app")}

      {phase.kind === "done" && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">Two-factor sign-in is set up, and this session is verified.</p>
          <p className="text-ink-muted text-sm leading-6">
            Once two-factor is required, paying out, refunds, royalty approvals and admin role changes ask for a code from the last 10 minutes.
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              if (phase.kind === "done") setPhase({ kind: "challenge", factorId: phase.factorId });
            }}
            className="self-start text-sm underline"
          >
            Verify again
          </button>
          {mode === "step-up" && (
            <a href={next} className="text-sm underline">
              Continue
            </a>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
