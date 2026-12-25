-- 0132: a slot whose show is in 'review' is still in use.
--
-- 0120 (slot decommission) and 0123 (the 'review' stage) were written on
-- separate branches. 0120's slots_guard_status refuses to retire a slot while
-- "an exhibition is scheduled or live on this slot", and lists those stages
-- as scheduled, installing, published, paused and ending. 'review' did not
-- exist yet, so a show that had been paused and was waiting for a curator
-- admin to put it live again did not stop its slot from being decommissioned.
-- Bible §69 invariant 15 plus §136 ("Both restored -> REVIEW -> ACTIVE"): the
-- show is still hanging on that slot, 0123 already counts it as live for
-- 0094's one live exhibition per slot index, and retiring the slot under it
-- would strand it with nowhere to go back live.
--
-- Only the decommission check changes. exhibitions_refuse_inactive_slot
-- (also 0120) is left as it is: its stage list is the stages that put a show
-- (back) on the wall, and review -> published is already in it, so a show in
-- review on a paused slot still cannot go live until the slot resumes. The
-- move paused -> review itself changes nothing on the wall, the same way a
-- pause leaves a show alone.
--
-- The function body is 0120's with 'review' added; the trigger is unchanged.
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create or replace function slots_guard_status() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status = 'decommissioned' then
    raise exception 'SLOT_DECOMMISSIONED' using errcode = 'check_violation',
      detail = 'A decommissioned slot cannot be brought back. Create a new slot instead.';
  end if;

  if new.status = 'decommissioned' then
    if exists (
      select 1 from exhibitions
      where wall_slot_id = new.id
        and status in ('scheduled', 'installing', 'published', 'paused', 'review', 'ending')
    ) then
      raise exception 'SLOT_IN_USE' using errcode = 'check_violation',
        detail = 'An exhibition is scheduled or live on this slot.';
    end if;
    if exists (
      select 1 from virtual_wall_placements
      where slot_id = new.id and removed_at is null
    ) then
      raise exception 'SLOT_IN_USE' using errcode = 'check_violation',
        detail = 'An artwork is still placed on this slot.';
    end if;
    if exists (
      select 1
      from pw_slots ps
      join pw_booking_slots bs on bs.slot_id = ps.id
      join pw_bookings b on b.id = bs.booking_id
      where ps.wallos_slot_id = new.id
        and b.status in ('held', 'paid')
        and b.end_date >= current_date
    ) then
      raise exception 'SLOT_IN_USE' using errcode = 'check_violation',
        detail = 'A booking on this slot has not finished yet.';
    end if;
  end if;

  return new;
end
$fn$;
