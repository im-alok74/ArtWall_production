"use client";

import { useState } from "react";

import { publishDemandWeights, type DemandWeightVersion } from "@/features/demand/actions";
import {
  MAX_HALF_LIFE_DAYS,
  MAX_SIGNAL_WEIGHT,
  MIN_HALF_LIFE_DAYS,
  SIGNAL_TYPES,
  type SignalType,
  type SignalWeights,
} from "@/features/demand/weights";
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
  const [confidences, setConfidences] = useState<Record<SignalType, string>>(() =>
    Object.fromEntries(SIGNAL_TYPES.map((t) => [t, String(live?.confidences[t] ?? 1)])) as Record<SignalType, string>
  );
  const [halfLifeDays, setHalfLifeDays] = useState(String(live?.halfLifeDays ?? 14));
  const [note, setNote] = useState("");
  const [justification, setJustification] = useState("");
  const [state, setState] = useState<ActionState>(IDLE);

  async function publish() {
    const table = (from: Record<SignalType, string>) =>
      Object.fromEntries(SIGNAL_TYPES.map((t) => [t, Number(from[t])])) as SignalWeights;
    const result = await publishDemandWeights({
      weights: table(weights),
      confidences: table(confidences),
      halfLifeDays: Number(halfLifeDays),
      note,
      justification,
    });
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
          Scoring policy
        </h2>
        <p className="text-ink-muted mt-1 max-w-2xl text-sm leading-6">
          An artwork&rsquo;s demand score is the sum, over its signals, of weight &times; confidence &times; recency decay. Weights are whole numbers from 0 to {MAX_SIGNAL_WEIGHT}; confidence runs from 0 (ignore) to 1 (fully trusted); a signal counts half as much after one half-life. Publishing makes a new version; older versions are kept so past scores can still be explained.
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
        <p className="text-label text-ink-muted mt-2 tracking-wider uppercase">Confidence</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {SIGNAL_TYPES.map((type) => (
            <Field key={type} label={LABELS[type]} htmlFor={`confidence-${type}`}>
              <input
                id={`confidence-${type}`}
                type="number"
                min={0}
                max={1}
                step={0.05}
                className={inputClass}
                value={confidences[type]}
                onChange={(e) => setConfidences((c) => ({ ...c, [type]: e.target.value }))}
                required
              />
            </Field>
          ))}
        </div>
        <Field label="Half-life (days)" htmlFor="half-life" hint="How quickly old signals fade.">
          <input
            id="half-life"
            type="number"
            min={MIN_HALF_LIFE_DAYS}
            max={MAX_HALF_LIFE_DAYS}
            step={1}
            className={inputClass}
            value={halfLifeDays}
            onChange={(e) => setHalfLifeDays(e.target.value)}
            required
          />
        </Field>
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
          warning="Every artwork's demand score is recomputed with this policy on the next aggregation run."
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
                  {SIGNAL_TYPES.map((t) => `${LABELS[t]} ${v.weights[t]} × ${v.confidences[t]}`).join(" · ")}
                </p>
                <p className="text-ink-muted mt-1 text-xs">Half-life {v.halfLifeDays} days</p>
                {v.note && <p className="mt-2 text-xs">{v.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
