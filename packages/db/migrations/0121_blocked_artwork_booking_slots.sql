-- 0121: a blocked artwork cannot be booked onto a physical-wall slot either.
--
-- Bible §69 invariant 4: "No exhibition for blocked artwork." 0092 enforced
-- it on exhibition_artworks and virtual_wall_placements, but the physical
-- wall has its own way of putting a work on a slot: pw_booking_slots.artwork_id
-- (one work per booked slot, 0064), mirrored into pw_bookings.artwork_id for
-- older readers. Neither was guarded, so a content admin's block stopped a
-- show but not an artist hanging the same work through a booking.
--
-- pw_bookings.artwork_id is not guarded: no code writes it directly, it is
-- only ever re-derived from the booking's slots (syncPrimaryArtworkIn), and
-- guarding a mirror would refuse an unrelated slot change on a booking that
-- happens to have a blocked work on another slot.
--
-- The check runs only when the artwork on the row actually changes. A booking
-- that already held a work before it was blocked can still be cancelled,
-- refunded, completed or have its primary artwork re-synced without the
-- trigger standing in the way; it is the act of putting a blocked work on a
-- slot that is refused. Clearing the artwork (null) is always allowed.
--
-- Same error text as 0092, so callers that already recognise ARTWORK_BLOCKED
-- need nothing new.
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create or replace function refuse_blocked_artwork_on_change() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
begin
  if new.artwork_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.artwork_id is not distinct from old.artwork_id then
    return new;
  end if;
  if exists (select 1 from artwork_blocks where artwork_id = new.artwork_id and lifted_at is null) then
    raise exception 'ARTWORK_BLOCKED' using errcode = 'check_violation';
  end if;
  return new;
end
$fn$;

drop trigger if exists pw_booking_slots_refuse_blocked on pw_booking_slots;
create trigger pw_booking_slots_refuse_blocked
  before insert or update of artwork_id on pw_booking_slots
  for each row execute function refuse_blocked_artwork_on_change();
