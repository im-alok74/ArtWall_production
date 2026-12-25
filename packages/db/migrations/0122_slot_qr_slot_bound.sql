-- 0122: a slot QR stays bound to its slot, for good.
--
-- Bible §69 invariant 12 ("Slot QR remains slot-bound") and Locked Rule 22
-- ("Permanent slot QR identifies the slot"). 0071 made a slot-subject token
-- storable, and features/wallos/slot-qr.ts issues one per slot, but nothing in
-- the database stopped a later write from re-pointing that row. One
-- `update pw_qr_tokens set subject_type = 'artwork' ...` would have turned a
-- sticker on a wall into a permanent artwork code, which is exactly the
-- QR -> permanent artwork shape §33 rules out.
--
-- Three rules, all on pw_qr_tokens:
--   1. A token's subject never changes if either side of the change is a
--      slot: a slot code cannot move to another slot or to an artwork, and an
--      artwork, artist, visitor or booking code cannot be turned into a slot
--      code. Revoking (revoked_at) is still allowed; that is how a damaged
--      sticker is retired and a new one issued.
--   2. A slot token must name a slot that exists when it is written. The
--      subject is polymorphic, so there is no foreign key to lean on.
--   3. A slot token never expires: it is printed once and has to keep working
--      through every rotation.
--
-- Fails if an existing slot token already has an expiry. Find them with:
--   select token, subject_id, expires_at from pw_qr_tokens
--   where subject_type = 'slot' and expires_at is not null;
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table pw_qr_tokens drop constraint if exists pw_qr_tokens_slot_never_expires;
alter table pw_qr_tokens
  add constraint pw_qr_tokens_slot_never_expires
  check (subject_type <> 'slot' or expires_at is null);

create or replace function pw_qr_tokens_slot_bound() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
begin
  if tg_op = 'UPDATE'
     and (new.subject_type is distinct from old.subject_type
          or new.subject_id is distinct from old.subject_id)
     and (old.subject_type = 'slot' or new.subject_type = 'slot') then
    raise exception 'SLOT_QR_SLOT_BOUND' using errcode = 'check_violation',
      detail = 'A slot QR always names the slot it was issued for. Revoke it and issue a new token instead.';
  end if;

  if new.subject_type = 'slot'
     and (tg_op = 'INSERT' or new.subject_id is distinct from old.subject_id)
     and not exists (select 1 from slots where id = new.subject_id) then
    raise exception 'SLOT_QR_UNKNOWN_SLOT' using errcode = 'foreign_key_violation',
      detail = format('No slot with id %s.', new.subject_id);
  end if;

  return new;
end
$fn$;

drop trigger if exists pw_qr_tokens_slot_bound on pw_qr_tokens;
create trigger pw_qr_tokens_slot_bound
  before insert or update of subject_type, subject_id on pw_qr_tokens
  for each row execute function pw_qr_tokens_slot_bound();
