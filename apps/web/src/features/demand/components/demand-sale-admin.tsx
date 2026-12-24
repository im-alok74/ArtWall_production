"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  deleteDemandThreshold,
  saveDemandThreshold,
  setDemandTriggeredSale,
  type DemandThresholdSettings,
} from "@/features/demand/actions";
import { DEFAULT_THRESHOLD_ID, MAX_THRESHOLD, MIN_THRESHOLD, scopeLabel } from "@/features/demand/thresholds";
import { ARTWORK_CATEGORIES, categoryLabel } from "@/features/marketplace/categories";
import { IDLE, type ActionState } from "@/features/physical-wall/action-state";
import { ConfirmStep, Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";

/**
 * Analytics Admin: the demand-triggered sale (Patent Cluster 2, Bible §42-44).
 * The on/off switch (0131) and the thresholds per scope (0127). Internal
 * numbers only (§44); this is never shown outside the admin shell.
 */
export function DemandSaleAdmin({ settings }: { settings: DemandThresholdSettings }) {
  return (
    <div className="flex flex-col gap-8">
      <SaleSwitch settings={settings} />
      <Thresholds settings={settings} />
    </div>
  );
}

function SaleSwitch({ settings }: { settings: DemandThresholdSettings }) {
  const router = useRouter();
  const [justification, setJustification] = useState("");
  const [state, setState] = useState<ActionState>(IDLE);
  const next = !settings.switchOn;
  const live = settings.switchOn && settings.deploymentGateOn;

  async function flip() {
    const result = await setDemandTriggeredSale({ enabled: next, justification });
    if (!result.ok) {
      setState({ status: "error", message: result.error });
      return;
    }
    setState({
      status: "ok",
      message: result.data.enabled
        ? "Switched on. It applies from the next aggregation run."
        : "Switched off. No new work opens for sale; works already open stay open.",
    });
    setJustification("");
    router.refresh();
  }

  return (
    <section aria-labelledby="demand-sale-switch" className="flex flex-col gap-3">
      <div>
        <h2 id="demand-sale-switch" className="font-heading text-section">
          Demand-triggered sale
        </h2>
        <p className="text-ink-muted mt-1 max-w-2xl text-sm leading-6">
          When this is on, the daily aggregation run opens an exhibited work for sale once its score reaches its threshold. Switching it off stops new works opening; a work that has already opened stays open.
        </p>
      </div>
      <form action={flip} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <p className="text-sm">
          Admin switch: <span className="font-medium">{settings.switchOn ? "On" : "Off"}</span>
          {settings.switchChangedAt ? (
            <span className="text-ink-muted"> (changed {new Date(settings.switchChangedAt).toLocaleString("en-IN")})</span>
          ) : null}
        </p>
        <p className="text-sm">
          Deployment setting (DEMAND_TRIGGERED_SALE_ENABLED):{" "}
          <span className="font-medium">{settings.deploymentGateOn ? "On" : "Off"}</span>
        </p>
        <p className="text-ink-muted text-xs leading-5">
          {live
            ? "Both are on, so sales are being triggered."
            : settings.switchOn
              ? "The switch is on but the deployment setting is off, so nothing is triggered until the deployment turns it on."
              : "Sales are not being triggered."}
        </p>
        <Field label="Justification" htmlFor="sale-switch-justification" hint="Why you are changing it. Kept in the audit log.">
          <input
            id="sale-switch-justification"
            className={inputClass}
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            required
            minLength={5}
            maxLength={500}
          />
        </Field>
        <ConfirmStep
          label={next ? "Turn on" : "Turn off"}
          warning={
            next
              ? "Exhibited works whose score has reached their threshold will open for sale on the next run. That cannot be undone for a work once it opens."
              : "No new work will open for sale. Works already open stay open."
          }
          disabled={justification.trim().length < 5}
        >
          <SubmitButton>{next ? "Confirm and turn on" : "Confirm and turn off"}</SubmitButton>
        </ConfirmStep>
        <FormStatus state={state} />
      </form>
    </section>
  );
}

function Thresholds({ settings }: { settings: DemandThresholdSettings }) {
  const router = useRouter();
  const def = settings.thresholds.find((t) => t.id === DEFAULT_THRESHOLD_ID);
  const [venueId, setVenueId] = useState("");
  const [artForm, setArtForm] = useState("");
  const [threshold, setThreshold] = useState(String(def?.threshold ?? 40));
  const [note, setNote] = useState("");
  const [justification, setJustification] = useState("");
  const [state, setState] = useState<ActionState>(IDLE);

  async function save() {
    const result = await saveDemandThreshold({ venueId, artForm, threshold: Number(threshold), note, justification });
    if (!result.ok) {
      setState({ status: "error", message: result.error });
      return;
    }
    setState({
      status: "ok",
      message: `${result.data.created ? "Added" : "Updated"}. It applies from the next aggregation run.`,
    });
    setJustification("");
    setNote("");
    router.refresh();
  }

  async function remove(id: string) {
    const reason = justification.trim();
    const result = await deleteDemandThreshold({ id, justification: reason });
    if (!result.ok) {
      setState({ status: "error", message: result.error });
      return;
    }
    setState({ status: "ok", message: "Removed. That scope now uses the next threshold up." });
    setJustification("");
    router.refresh();
  }

  return (
    <section aria-labelledby="demand-thresholds" className="flex flex-col gap-4">
      <div>
        <h2 id="demand-thresholds" className="font-heading text-section">
          Thresholds
        </h2>
        <p className="text-ink-muted mt-1 max-w-2xl text-sm leading-6">
          Whole points, the same unit as the demand score. The most specific row wins: venue and art form, then venue, then art form, then the platform default. Raising a threshold never closes a sale that has already opened.
        </p>
      </div>

      {settings.thresholds.length === 0 ? (
        <p className="text-ink-muted text-sm">No thresholds could be loaded.</p>
      ) : (
        <ul className="flex max-w-2xl flex-col gap-2">
          {settings.thresholds.map((t) => (
            <li key={t.id} className="border-hairline flex items-start justify-between gap-4 rounded-md border p-4 text-sm">
              <div>
                <p className="font-medium">
                  {scopeLabel({ venueName: t.venueName, artForm: t.artForm ? categoryLabel(t.artForm) : null })}
                </p>
                <p className="text-ink-muted mt-1 text-xs">
                  {t.threshold} points · updated {new Date(t.updatedAt).toLocaleString("en-IN")}
                </p>
                {t.note && <p className="mt-1 text-xs">{t.note}</p>}
              </div>
              {t.id !== DEFAULT_THRESHOLD_ID && (
                <form action={() => remove(t.id)}>
                  <SubmitButton variant="danger" disabled={justification.trim().length < 5}>
                    Remove
                  </SubmitButton>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      <form action={save} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <p className="text-sm font-medium">Set a threshold</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Venue" htmlFor="threshold-venue">
            <select id="threshold-venue" className={inputClass} value={venueId} onChange={(e) => setVenueId(e.target.value)}>
              <option value="">Any venue</option>
              {settings.venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Art form" htmlFor="threshold-art-form">
            <select id="threshold-art-form" className={inputClass} value={artForm} onChange={(e) => setArtForm(e.target.value)}>
              <option value="">Any art form</option>
              {ARTWORK_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(c)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Threshold (points)" htmlFor="threshold-value" hint="Leave venue and art form on Any to change the platform default.">
          <input
            id="threshold-value"
            type="number"
            min={MIN_THRESHOLD}
            max={MAX_THRESHOLD}
            step={1}
            className={inputClass}
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            required
          />
        </Field>
        <Field label="Note" htmlFor="threshold-note" hint="Optional. Shown in the list above.">
          <input id="threshold-note" className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <Field
          label="Justification"
          htmlFor="threshold-justification"
          hint="Why you are changing it. Kept in the audit log, and needed to remove a row too."
        >
          <input
            id="threshold-justification"
            className={inputClass}
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            required
            minLength={5}
            maxLength={500}
          />
        </Field>
        <SubmitButton disabled={justification.trim().length < 5}>Save threshold</SubmitButton>
        <FormStatus state={state} />
      </form>
    </section>
  );
}
