"use client";

import { useState } from "react";

import { publishDemandWeights, type DemandWeightVersion } from "@/features/demand/actions";
import { MAX_SIGNAL_WEIGHT, SIGNAL_TYPES, type SignalType, type SignalWeights } from "@/features/demand/weights";
import { IDLE, type ActionState } from "@/features/physical-wall/action-state";
import { ConfirmStep, Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";

const LABELS: Record<SignalType, string> = {
  view: "Artwork page view",
  scan: "QR scan",
  nfc_tap: "NFC tap",
  wishlist: "Save / wishlist",
  share: "Share",
  inquiry: "Inquiry",
  buy_click: "Buy click",
  offer: "Offer made",
};

/**
 * Analytics Admin: publish a new Demand Engine weight version (Bible §43).
 * Internal numbers only (§44); this form is never shown outside the admin shell.
 */
export function DemandWeightsAdmin({ versions }: { versions: DemandWeightVersion[] }) {
  const live = versions.find((v) => v.effectiveTo === null) ?? null;
  const [weights, setWeights] = useState<Record<SignalType, string>>(() =>
    Object.fromEntries(SIGNAL_TYPES.map((t) => [t, String(live?.weights[t] ?? 0)])) as Record<SignalType, string>
  );
  const [note, setNote] = useState("");
  const [justification, setJustification] = useState("");
  const [state, setState] = useState<ActionState>(IDLE);

  async function publish() {
    const parsed = Object.fromEntries(SIGNAL_TYPES.map((t) => [t, Number(weights[t])])) as SignalWeights;
    const result = await publishDemandWeights({ weights: parsed, note, justification });
    if (!result.ok) {
      setState({ status: "error", message: result.error });
      return;
    }
    setState({ status: "ok", message: `Version ${result.data.version} is live. It applies from the next aggregation run.` });
    setJustification("");
    setNote("");
  }

  return (
    <section aria-labelledby="demand-weights" className="flex flex-col gap-6">
      <div>
        <h2 id="demand-weights" className="font-heading text-section">
          Signal weights
        </h2>
        <p className="text-ink-muted mt-1 max-w-2xl text-sm leading-6">
          How much each kind of signal counts towards an artwork&rsquo;s demand score. Publishing makes a new version; older versions are kept so past scores can still be explained. Whole numbers from 0 to {MAX_SIGNAL_WEIGHT}.
        </p>
      </div>

      <form action={publish} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <div className="grid gap-3 sm:grid-cols-2">
          {SIGNAL_TYPES.map((type) => (
            <Field key={type} label={LABELS[type]} htmlFor={`weight-${type}`}>
              <input
                id={`weight-${type}`}
                type="number"
                min={0}
                max={MAX_SIGNAL_WEIGHT}
                step={1}
                className={inputClass}
                value={weights[type]}
                onChange={(e) => setWeights((w) => ({ ...w, [type]: e.target.value }))}
                required
              />
            </Field>
          ))}
        </div>
        <Field label="Note" htmlFor="weights-note" hint="Optional. Shown in the version history.">
          <input id="weights-note" className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <Field label="Justification" htmlFor="weights-justification" hint="Why you are changing the weights. Kept in the audit log.">
          <input
            id="weights-justification"
            className={inputClass}
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            required
            minLength={5}
            maxLength={500}
          />
        </Field>
        <ConfirmStep
          label="Publish new weights"
          warning="Every artwork's demand score is recomputed with these weights on the next aggregation run."
          disabled={justification.trim().length < 5}
        >
          <SubmitButton>Confirm and publish</SubmitButton>
        </ConfirmStep>
        <FormStatus state={state} />
      </form>

      <div>
        <h3 className="text-sm font-medium">Version history</h3>
        {versions.length === 0 ? (
          <p className="text-ink-muted mt-2 text-sm">No versions yet.</p>
        ) : (
          <ul className="mt-3 flex max-w-2xl flex-col gap-3">
            {versions.map((v) => (
              <li key={v.id} className="border-hairline rounded-md border p-4 text-sm">
                <p className="font-medium">
                  Version {v.version}
                  {v.effectiveTo === null ? " (live)" : ""}
                </p>
                <p className="text-ink-muted mt-1 text-xs">
                  From {new Date(v.effectiveFrom).toLocaleString("en-IN")}
                  {v.effectiveTo ? ` to ${new Date(v.effectiveTo).toLocaleString("en-IN")}` : ""}
                  {v.createdBy ? ` · by ${v.createdBy}` : ""}
                </p>
                <p className="text-ink-muted mt-2 text-xs">
                  {SIGNAL_TYPES.map((t) => `${LABELS[t]} ${v.weights[t]}`).join(" · ")}
                </p>
                {v.note && <p className="mt-2 text-xs">{v.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
