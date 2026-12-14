"use client";

import { useActionState } from "react";

import { IDLE } from "@/features/physical-wall/action-state";
import { FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import { grantVenueRoleByEmail, revokeVenueRole, type VenueRoleAssignment } from "@/features/wallos/venue-roles";

const ROLE_LABEL: Record<string, string> = {
  venue_owner: "Venue Owner",
  wall_manager: "Wall Manager",
  wall_consultant: "Wall Consultant",
};

/** Who can run this venue's walls (Bible §13): grant and remove venue roles. */
export function VenueRolesPanel({ venueId, assignments }: { venueId: string; assignments: VenueRoleAssignment[] }) {
  const [grantState, grantAction] = useActionState(grantVenueRoleByEmail, IDLE);
  const [revokeState, revokeAction] = useActionState(revokeVenueRole, IDLE);
  return (
    <section className="border-hairline rounded-md border p-5">
      <h2 className="font-heading text-card">Venue team</h2>
      <p className="text-ink-muted mt-2 text-sm leading-6">
        A Wall Manager runs this venue&rsquo;s listing, wall sizes and slot prices at /wall-manager. A
        Wall Consultant is an outside advisor. Neither gets admin access.
      </p>

      {assignments.length > 0 ? (
        <ul className="mt-4 flex flex-col gap-2">
          {assignments.map((a) => (
            <li key={a.id} className="border-hairline flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
              <span className="flex-1">
                <span className="font-medium">{a.name || a.email}</span>{" "}
                <span className="text-ink-muted">· {a.email} · {ROLE_LABEL[a.role] ?? a.role}</span>
              </span>
              <form action={revokeAction}>
                <input type="hidden" name="assignmentId" value={a.id} />
                <SubmitButton variant="danger">Remove</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ink-muted mt-4 text-sm">Nobody manages this venue yet.</p>
      )}
      <FormStatus state={revokeState} />

      <form action={grantAction} className="mt-4 flex flex-wrap items-end gap-2">
        <input type="hidden" name="venueId" value={venueId} />
        <input name="email" type="email" required placeholder="their@email.com" aria-label="Email" className={`${inputClass} h-9 flex-1`} />
        <select name="role" aria-label="Role" defaultValue="wall_manager" className={`${inputClass} h-9`}>
          <option value="wall_manager">Wall Manager</option>
          <option value="wall_consultant">Wall Consultant</option>
          <option value="venue_owner">Venue Owner</option>
        </select>
        <SubmitButton>Grant</SubmitButton>
      </form>
      <FormStatus state={grantState} />
    </section>
  );
}
