-- 0124: condition reports, before and after, append-only.
--
-- Bible §87 (condition reports) and §69 invariant 8 ("Condition reports are
-- append-only"); §40 puts CONDITION-BEFORE ahead of installation and
-- CONDITION-AFTER after de-installation. Until now the only condition record
-- was pw_condition_photos (0009/0025): loose photos on a physical-wall
-- booking, with no grade and nothing at all for an exhibition.
--
-- One row is one report: the subject (an exhibition or a booking, exactly
-- one of the two), the stage (before or after), a grade, notes, the
-- Cloudinary public ids of its photos, and who filed it. A correction is a
-- new report, never an edit, so the history of what state a work arrived and
-- left in cannot be rewritten.
--
-- Append-only the 0028 way: a BEFORE trigger refuses UPDATE, DELETE and
-- TRUNCATE, and the privileges are revoked. Two narrow exceptions, both for
-- DPDP erasure (features/physical-wall/data-rights.ts):
--   * reporter_id and artwork_id may only be cleared, which is what their
--     ON DELETE SET NULL does when the reporter or the artwork is erased;
--   * a report on an exhibition may be deleted while erasing that
--     exhibition's owner, because erasure deletes the exhibition itself.
-- Reports on bookings are never deleted: bookings are retained records.
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create table if not exists condition_reports (
  id               text        primary key,
  exhibition_id    text        references exhibitions (id) on delete restrict,
  booking_id       text        references pw_bookings (id) on delete restrict,
  -- Which work, when the subject holds more than one. Optional.
  artwork_id       text        references artworks (id) on delete set null,
  stage            text        not null,
  grade            text        not null,
  notes            text,
  photo_public_ids text[]      not null default '{}',
  reporter_id      text        references "user" (id) on delete set null,
  created_at       timestamptz not null default now(),
  constraint condition_reports_one_subject check ((exhibition_id is null) <> (booking_id is null)),
  constraint condition_reports_stage_check check (stage in ('before', 'after')),
  constraint condition_reports_grade_check check (grade in ('excellent', 'good', 'fair', 'damaged')),
  -- A damaged grade with no word on what is damaged is not a report.
  constraint condition_reports_damaged_has_notes check (grade <> 'damaged' or length(btrim(coalesce(notes, ''))) > 0),
  constraint condition_reports_notes_length check (notes is null or length(notes) <= 4000),
  constraint condition_reports_photo_count check (cardinality(photo_public_ids) <= 20)
);

create index if not exists condition_reports_exhibition_idx
  on condition_reports (exhibition_id, stage, created_at desc) where exhibition_id is not null;
create index if not exists condition_reports_booking_idx
  on condition_reports (booking_id, stage, created_at desc) where booking_id is not null;
create index if not exists condition_reports_artwork_idx
  on condition_reports (artwork_id) where artwork_id is not null;
create index if not exists condition_reports_reporter_idx
  on condition_reports (reporter_id) where reporter_id is not null;

create or replace function condition_reports_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
declare
  erasing text := artwall_erasing_user();
begin
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - 'reporter_id' - 'artwork_id') = (to_jsonb(old) - 'reporter_id' - 'artwork_id')
       and (new.reporter_id is null or new.reporter_id is not distinct from old.reporter_id)
       and (new.artwork_id is null or new.artwork_id is not distinct from old.artwork_id) then
      return new;
    end if;
  elsif tg_op = 'DELETE' then
    if erasing is not null and old.exhibition_id is not null
       and exists (select 1 from exhibitions e where e.id = old.exhibition_id and e.user_id = erasing) then
      return old;
    end if;
  end if;
  raise exception 'condition_reports is append-only: % is not allowed', tg_op
    using errcode = 'restrict_violation';
end
$fn$;

drop trigger if exists condition_reports_append_only on condition_reports;
create trigger condition_reports_append_only
  before update or delete on condition_reports
  for each row execute function condition_reports_guard();

drop trigger if exists condition_reports_no_truncate on condition_reports;
create trigger condition_reports_no_truncate
  before truncate on condition_reports
  for each statement execute function artwall_append_only();

-- DELETE stays granted, as for provenance_events: erasure needs it and the
-- trigger scopes it. UPDATE comes back for the two clearable columns only, so
-- their ON DELETE SET NULL can run (the same reason 0028 grants
-- pw_damage_records.artwork_id back).
revoke update, truncate on condition_reports from public, current_user;
grant update (reporter_id, artwork_id) on condition_reports to current_user;

alter table condition_reports enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on condition_reports;
    create policy artwall_app_all on condition_reports for all to artwall_app using (true) with check (true);
    revoke update, truncate on condition_reports from artwall_app;
    grant update (reporter_id, artwork_id) on condition_reports to artwall_app;
  end if;
end
$do$;
