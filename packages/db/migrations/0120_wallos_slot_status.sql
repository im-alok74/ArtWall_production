-- 0120: WallOS slot status, and a decommissioned slot can never take a show.
--
-- Bible §69 invariant 15: "Decommissioned slot cannot accept exhibition."
-- Until now `slots` (0050) had no status at all, so a slot that had been
-- taken off the wall was indistinguishable from a working one.
--
-- Three states:
--   active          the slot is in service and can be booked or matched.
--   paused          temporarily out of service (wall repainting, a broken
--                   light). Nothing new may go on it; a show already on it is
--                   left alone so a pause never pulls art off a wall.
--   decommissioned  permanently retired. Terminal: a slot that comes back is
--                   a new slot with a new QR, so the old code never starts
--                   pointing at a different spot (invariant 12).
--
-- The refusal lives here, not only in the server actions, because three
-- different tables put things on a slot (exhibitions.wall_slot_id from 0079,
-- virtual_wall_placements from 0073, and pw_booking_slots through the
-- pw_slots.wallos_slot_id bridge from 0050), and the invariant has to hold
-- for every writer, seed scripts included.
--
-- Existing rows become 'active', which is what they were in practice.
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table slots
  add column if not exists status text not null default 'active';

alter table slots drop constraint if exists slots_status_check;
alter table slots
  add constraint slots_status_check check (status in ('active', 'paused', 'decommissioned'));

create index if not exists slots_not_active_idx on slots (status) where status <> 'active';

comment on column slots.status is
  'active | paused | decommissioned (0120). Only an active slot accepts a new exhibition, virtual placement or booking. decommissioned is terminal.';

-- ---------------------------------------------------------------------------
-- 1. The slot's own status moves
-- ---------------------------------------------------------------------------
-- decommissioned is terminal, and a slot cannot be decommissioned while
-- something is on it or booked onto it: retiring it would strand that show.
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
        and status in ('scheduled', 'installing', 'published', 'paused', 'ending')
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

drop trigger if exists slots_guard_status on slots;
create trigger slots_guard_status
  before update of status on slots
  for each row execute function slots_guard_status();

-- ---------------------------------------------------------------------------
-- 2. Exhibitions
-- ---------------------------------------------------------------------------
-- Checked when a show is put on a slot, and when a show already on a slot
-- moves into a stage that puts it (back) on the wall. Moving a live show to
-- paused, ending or ended is always allowed, so a slot that is paused or
-- retired can still be cleared.
create or replace function exhibitions_refuse_inactive_slot() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
declare
  slot_status text;
begin
  if new.wall_slot_id is null then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.wall_slot_id is not distinct from old.wall_slot_id
     and (new.status is not distinct from old.status
          or new.status not in ('scheduled', 'installing', 'published')) then
    return new;
  end if;

  select status into slot_status from slots where id = new.wall_slot_id;
  if slot_status is not null and slot_status <> 'active' then
    raise exception 'SLOT_NOT_ACTIVE' using errcode = 'check_violation',
      detail = format('Slot %s is %s.', new.wall_slot_id, slot_status);
  end if;
  return new;
end
$fn$;

drop trigger if exists exhibitions_refuse_inactive_slot on exhibitions;
create trigger exhibitions_refuse_inactive_slot
  before insert or update of wall_slot_id, status on exhibitions
  for each row execute function exhibitions_refuse_inactive_slot();

-- ---------------------------------------------------------------------------
-- 3. Virtual wall placements
-- ---------------------------------------------------------------------------
create or replace function virtual_placements_refuse_inactive_slot() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
declare
  slot_status text;
begin
  if tg_op = 'UPDATE' and new.slot_id is not distinct from old.slot_id then
    return new;
  end if;
  select status into slot_status from slots where id = new.slot_id;
  if slot_status is not null and slot_status <> 'active' then
    raise exception 'SLOT_NOT_ACTIVE' using errcode = 'check_violation',
      detail = format('Slot %s is %s.', new.slot_id, slot_status);
  end if;
  return new;
end
$fn$;

drop trigger if exists virtual_wall_placements_refuse_inactive_slot on virtual_wall_placements;
create trigger virtual_wall_placements_refuse_inactive_slot
  before insert or update of slot_id on virtual_wall_placements
  for each row execute function virtual_placements_refuse_inactive_slot();

-- ---------------------------------------------------------------------------
-- 4. Physical-wall bookings (through the pw_slots bridge)
-- ---------------------------------------------------------------------------
-- A pw_slots row with no hierarchy leaf (wallos_slot_id null) has no status
-- to check and is left alone, exactly as before this migration.
create or replace function pw_booking_slots_refuse_inactive_slot() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
declare
  slot_status text;
begin
  if tg_op = 'UPDATE' and new.slot_id is not distinct from old.slot_id then
    return new;
  end if;
  select s.status into slot_status
  from pw_slots ps
  join slots s on s.id = ps.wallos_slot_id
  where ps.id = new.slot_id;
  if slot_status is not null and slot_status <> 'active' then
    raise exception 'SLOT_NOT_ACTIVE' using errcode = 'check_violation',
      detail = format('Slot %s is %s.', new.slot_id, slot_status);
  end if;
  return new;
end
$fn$;

drop trigger if exists pw_booking_slots_refuse_inactive_slot on pw_booking_slots;
create trigger pw_booking_slots_refuse_inactive_slot
  before insert or update of slot_id on pw_booking_slots
  for each row execute function pw_booking_slots_refuse_inactive_slot();
