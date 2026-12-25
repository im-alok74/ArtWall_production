-- 0125: configurable Demand Engine weights (Bible §43: "Weights configurable").
--
-- Until now the weight of each signal type lived only as a constant in
-- src/features/demand/signals.ts and was copied onto every demand_signals row
-- at write time. That made a weight change a code deploy, and it could never
-- re-weight signals already recorded.
--
-- This stores the weights as versioned rows, the same pattern as
-- commission_policy_versions (0044): one open version (effective_to is null),
-- older versions closed but kept, never edited and never deleted, so any past
-- score can be explained by the version that produced it. The aggregation job
-- reads the open version; demand_signals.weight stays as the default snapshot
-- taken at write time and is only used for a signal type the open version
-- does not list.
--
-- Weights are internal (Bible §44): nothing public ever reads this table.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create table if not exists demand_weight_versions (
  id text primary key,
  version integer not null,
  -- {"view": 1, "scan": 3, ...}: signal type to a whole-number weight.
  weights jsonb not null,
  effective_from timestamptz not null default now(),
  effective_to timestamptz,
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  constraint demand_weight_versions_weights_object check (jsonb_typeof(weights) = 'object')
);

create unique index if not exists demand_weight_versions_version_unique
  on demand_weight_versions (version);

-- At most one open version. A constant expression, not effective_to itself,
-- because NULLs never collide in a btree (see 0044 for the same trick).
create unique index if not exists demand_weight_versions_one_open
  on demand_weight_versions ((true)) where effective_to is null;

-- A published version is a record of how scores were computed: only
-- effective_to (closing it when a newer one is published) may change.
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

drop trigger if exists demand_weight_versions_no_mutate on demand_weight_versions;
create trigger demand_weight_versions_no_mutate
  before update or delete on demand_weight_versions
  for each row execute function demand_weight_versions_immutable();

-- Version 1 is exactly the table that was hardcoded in signals.ts, so the
-- first aggregation run after this migration gives the same scores as before.
insert into demand_weight_versions (id, version, weights, note)
values (
  'dwv_v1',
  1,
  '{"view": 1, "scan": 3, "nfc_tap": 5, "wishlist": 3, "share": 1, "inquiry": 3, "buy_click": 5, "offer": 5}'::jsonb,
  'Initial weights: the Bible §14 bands (LOW 1, MEDIUM 3, HIGH 5) that signals.ts hardcoded before 0125.'
)
on conflict (id) do nothing;

alter table demand_weight_versions enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on demand_weight_versions;
    create policy artwall_app_all on demand_weight_versions for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
