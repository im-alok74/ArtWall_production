-- 0129: recency decay and per-signal confidence for the Demand Engine.
--
-- Bible §43: Demand = Σ(signal × confidence × recency_decay). Until now the
-- aggregate was a plain Σ(weight × value): a view a year ago counted as much as
-- one today, and an anonymous page view counted as much as a verified NFC tap
-- of equal weight.
--
-- Both knobs join the weights in demand_weight_versions (0125), so one
-- published version is the whole scoring policy and any past score can be
-- explained by the version that produced it:
--   confidences     signal type to a factor from 0 to 1
--   half_life_days  a signal counts half as much after this many days
--
-- demand_aggregates.score stays an integer (DB-2.08 keeps floating point out
-- of every column): the job sums the fractional contributions and rounds the
-- total, so the score is whole points. A single anonymous view (0.3) rounds
-- away on its own, but four of them add up to a point, which is the intent.
-- Internal only (§44).
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table demand_weight_versions
  add column if not exists confidences jsonb not null
    default '{"view": 0.3, "scan": 0.8, "nfc_tap": 1, "wishlist": 0.7, "share": 0.5, "inquiry": 0.9, "buy_click": 0.7, "offer": 1}'::jsonb,
  add column if not exists half_life_days integer not null default 14;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'demand_weight_versions_confidences_object') then
    alter table demand_weight_versions
      add constraint demand_weight_versions_confidences_object check (jsonb_typeof(confidences) = 'object');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'demand_weight_versions_half_life_range') then
    alter table demand_weight_versions
      add constraint demand_weight_versions_half_life_range check (half_life_days between 1 and 365);
  end if;
end
$do$;

-- The two new columns are part of the published record, so they are frozen
-- exactly like the weights.
create or replace function demand_weight_versions_immutable() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'demand_weight_versions rows are never deleted'
      using errcode = 'restrict_violation';
  end if;
  if new.id is distinct from old.id
    or new.version is distinct from old.version
    or new.weights is distinct from old.weights
    or new.confidences is distinct from old.confidences
    or new.half_life_days is distinct from old.half_life_days
    or new.effective_from is distinct from old.effective_from
    or new.note is distinct from old.note
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
  then
    raise exception 'demand_weight_versions: row % is immutable except for effective_to', old.id
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;
