-- 0137: the Blockchain Admin NFC manager (search, revoke, replace, scan history,
-- tamper alerts).
--
-- 1. art_tag_scans keeps unverified scans too, with why they failed, so an admin
--    can see a tag being probed. `verified` defaults to true: every row written
--    before this migration came from a scan that passed its SUN/QR check (the
--    only path that inserted one). Still no IP address or user agent is stored.
-- 2. art_tags records a revoke or a replacement on the tag itself. A revoked tag
--    no longer binds its artwork (artwork_id goes null, which every binding read
--    already respects); revoked_artwork_id remembers which work it was on. A
--    replaced chip is revoked with replaced_by_tag_id set. Revoked is final: the
--    trigger below refuses to move a tag out of 'revoked' or bind it again
--    (Bible rule 15, a retired chip never comes back).
-- 3. provenance_events gains 'tag_revoked' and 'tag_replaced' (rules 15, 43).
-- 4. pending_safe_actions: calls only the Safe can make on chain (here
--    ArtworkRegistry.replaceNfcTag), stored with their calldata so a signer can
--    paste them into the Safe Transaction Builder. The app never sends them.

alter table art_tag_scans add column if not exists verified boolean not null default true;
alter table art_tag_scans add column if not exists reason text;

alter table art_tag_scans drop constraint if exists art_tag_scans_reason_check;
alter table art_tag_scans add constraint art_tag_scans_reason_check check (
  (verified and reason is null)
  or (not verified and reason in ('bad_signature', 'replay', 'malformed', 'revoked'))
);

-- The tamper threshold counts a tag's failed scans in the last 24 hours.
create index if not exists art_tag_scans_unverified_idx
  on art_tag_scans (tag_id, scanned_at) where not verified;

alter table art_tags add column if not exists revoked_at timestamptz;
alter table art_tags add column if not exists revoked_reason text;
alter table art_tags add column if not exists revoked_artwork_id text references artworks (id) on delete set null;
alter table art_tags add column if not exists replaced_by_tag_id text references art_tags (id) on delete set null;

alter table art_tags drop constraint if exists art_tags_revoked_fields_check;
alter table art_tags add constraint art_tags_revoked_fields_check check (
  binding_status = 'revoked' or (revoked_at is null and replaced_by_tag_id is null)
);

create index if not exists art_tags_revoked_artwork_idx on art_tags (revoked_artwork_id) where revoked_artwork_id is not null;

create or replace function art_tags_revoked_is_final() returns trigger
language plpgsql as $$
begin
  if old.binding_status = 'revoked' and (
       new.binding_status <> 'revoked'
       or (new.artwork_id is not null and new.artwork_id is distinct from old.artwork_id)
     ) then
    raise exception 'art_tags %: a revoked tag cannot be bound again (rule 15)', old.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists art_tags_revoked_is_final on art_tags;
create trigger art_tags_revoked_is_final
  before update on art_tags
  for each row execute function art_tags_revoked_is_final();

alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled','royalty_updated',
                        'registration_requested','tag_revoked','tag_replaced','unbound'));

create table if not exists pending_safe_actions (
  id             text primary key,
  kind           text not null check (kind in ('replace_nfc_tag')),
  contract       text not null,
  function_sig   text not null,
  args           jsonb not null,
  calldata       text not null check (calldata ~ '^0x[0-9a-f]+$'),
  subject_type   text not null,
  subject_id     text not null,
  reason         text not null,
  status         text not null default 'pending' check (status in ('pending', 'executed', 'cancelled')),
  requested_by   text references "user" (id) on delete set null,
  tx_hash        text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- One open call per subject and kind: a second replace of the same chip waits
-- for the first to be executed or cancelled.
create unique index if not exists pending_safe_actions_open_uidx
  on pending_safe_actions (kind, subject_id) where status = 'pending';
