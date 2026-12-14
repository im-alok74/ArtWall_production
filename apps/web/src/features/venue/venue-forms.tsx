"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";

import { IDLE } from "@/features/physical-wall/action-state";
import { Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import {
  addVenueSlotForm,
  addVenueWallForm,
  grantVenueTeamForm,
  registerVenueForm,
  removeVenueTeamForm,
  type VenueDashboard,
} from "@/features/venue/actions";
import { WAAS_TIER_LABELS, WAAS_TIERS } from "@/features/venue/tiers";
import { VENUE_TYPE_LABELS, VENUE_TYPES } from "@/features/wallos/wall-manager/venue-types";

export function RegisterVenueForm() {
  const router = useRouter();
  const [state, action] = useActionState(registerVenueForm, IDLE);
  const venueId = state.status === "ok" ? (state.data as { venueId?: string } | undefined)?.venueId : undefined;
  useEffect(() => {
    if (venueId) router.push(`/venue/${venueId}`);
  }, [venueId, router]);

  return (
    <form action={action} className="flex max-w-xl flex-col gap-4">
      <Field label="Business name" htmlFor="org">
        <input id="org" name="organizationName" required className={inputClass} placeholder="Agarwal Hospitality" />
      </Field>
      <Field label="Venue name" htmlFor="venue">
        <input id="venue" name="venueName" required className={inputClass} placeholder="Amber Cafe" />
      </Field>
      <Field label="What kind of place" htmlFor="type">
        <select id="type" name="venueType" required defaultValue="cafe" className={inputClass}>
          {VENUE_TYPES.map((t) => (
            <option key={t} value={t}>
              {VENUE_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Address (optional)" htmlFor="addr">
        <input id="addr" name="addressLine" className={inputClass} />
      </Field>
      <div className="flex flex-wrap gap-3">
        <Field label="City" htmlFor="city">
          <input id="city" name="city" required className={inputClass} placeholder="Jaipur" />
        </Field>
        <Field label="State (optional)" htmlFor="state">
          <input id="state" name="state" className={inputClass} />
        </Field>
        <Field label="PIN code (optional)" htmlFor="pin">
          <input id="pin" name="pincode" inputMode="numeric" maxLength={6} className={inputClass} />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-small font-medium">Plan</legend>
        {WAAS_TIERS.map((tier) => (
          <label key={tier} className="border-hairline flex items-start gap-3 rounded-md border p-3 text-sm">
            <input type="radio" name="waasTier" value={tier} defaultChecked={tier === "basic"} className="mt-1" />
            <span>
              <span className="font-medium">{WAAS_TIER_LABELS[tier].name}</span> · {WAAS_TIER_LABELS[tier].price}
              <span className="text-ink-muted block">{WAAS_TIER_LABELS[tier].share}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <SubmitButton>Register venue</SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function VenueDashboardForms({ data }: { data: VenueDashboard }) {
  const [wallState, wallAction] = useActionState(addVenueWallForm, IDLE);
  const [slotState, slotAction] = useActionState(addVenueSlotForm, IDLE);
  const [teamState, teamAction] = useActionState(grantVenueTeamForm, IDLE);
  const [removeState, removeAction] = useActionState(removeVenueTeamForm, IDLE);
  const venueId = data.venue.id;

  return (
    <div className="flex flex-col gap-8">
      <section className="border-hairline rounded-md border p-5">
        <h2 className="font-heading text-card">Walls and slots</h2>
        <p className="text-ink-muted mt-1 text-sm">
          A wall is the physical surface; a slot is the space on it an artist or exhibition takes.
        </p>
        {data.walls.length === 0 && <p className="text-ink-muted mt-4 text-sm">No walls yet. Add your first one below.</p>}
        <ul className="mt-4 flex flex-col gap-3">
          {data.walls.map((wall) => (
            <li key={wall.id} className="border-hairline rounded-md border p-4">
              <p className="font-medium">
                {wall.name}
                {wall.widthCm && wall.heightCm ? (
                  <span className="text-ink-muted text-sm"> · {wall.widthCm} x {wall.heightCm} cm</span>
                ) : null}
              </p>
              <ul className="mt-2 flex flex-wrap gap-2 text-sm">
                {wall.slots.map((slot) => (
                  <li key={slot.id} className="border-hairline rounded border px-2 py-1">
                    Slot {slot.label}
                    {slot.live ? <span className="text-signal"> · showing {slot.live}</span> : <span className="text-ink-muted"> · free</span>}
                  </li>
                ))}
              </ul>
              <form action={slotAction} className="mt-3 flex flex-wrap items-end gap-2">
                <input type="hidden" name="venueId" value={venueId} />
                <input type="hidden" name="wallId" value={wall.id} />
                <input name="label" required maxLength={40} placeholder="Slot label, e.g. A1" aria-label="Slot label" className={`${inputClass} h-9`} />
                <SubmitButton variant="quiet">Add slot</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
        <FormStatus state={slotState} />
        <form action={wallAction} className="border-hairline mt-4 flex flex-wrap items-end gap-3 border-t pt-4">
          <input type="hidden" name="venueId" value={venueId} />
          <Field label="Wall name" htmlFor="wall-name">
            <input id="wall-name" name="name" required className={inputClass} placeholder="Wall beside the counter" />
          </Field>
          <Field label="Width cm" htmlFor="wall-w">
            <input id="wall-w" name="widthCm" inputMode="numeric" className={`${inputClass} w-24`} />
          </Field>
          <Field label="Height cm" htmlFor="wall-h">
            <input id="wall-h" name="heightCm" inputMode="numeric" className={`${inputClass} w-24`} />
          </Field>
          <SubmitButton>Add wall</SubmitButton>
        </form>
        <FormStatus state={wallState} />
      </section>

      <section className="border-hairline rounded-md border p-5">
        <h2 className="font-heading text-card">Your team</h2>
        <p className="text-ink-muted mt-1 text-sm">
          A Wall Manager runs listing, sizes and slot prices at /wall-manager. A Wall Consultant is an outside
          advisor. You can make yourself the Wall Manager too.
        </p>
        <ul className="mt-4 flex flex-col gap-2">
          {data.team.map((m) => (
            <li key={m.id} className="border-hairline flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
              <span className="flex-1">
                <span className="font-medium">{m.name || m.email}</span>{" "}
                <span className="text-ink-muted">
                  · {m.email} · {m.role === "venue_owner" ? "Owner" : m.role === "wall_manager" ? "Wall Manager" : "Wall Consultant"}
                </span>
              </span>
              {m.role !== "venue_owner" && (
                <form action={removeAction}>
                  <input type="hidden" name="venueId" value={venueId} />
                  <input type="hidden" name="assignmentId" value={m.id} />
                  <SubmitButton variant="danger">Remove</SubmitButton>
                </form>
              )}
            </li>
          ))}
        </ul>
        <FormStatus state={removeState} />
        <form action={teamAction} className="mt-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="venueId" value={venueId} />
          <input name="email" type="email" required placeholder="their@email.com" aria-label="Email" className={`${inputClass} h-9 flex-1`} />
          <select name="role" aria-label="Role" defaultValue="wall_manager" className={`${inputClass} h-9`}>
            <option value="wall_manager">Wall Manager</option>
            <option value="wall_consultant">Wall Consultant</option>
          </select>
          <SubmitButton>Add</SubmitButton>
        </form>
        <FormStatus state={teamState} />
      </section>
    </div>
  );
}
