-- 0131: an admin switch for the demand-triggered sale (Patent Cluster 2, Bible §42-44).
--
-- 0127 put the thresholds in demand_thresholds but left the on/off decision in
-- an environment variable (DEMAND_TRIGGERED_SALE_ENABLED), so changing it
-- meant a redeploy and left no record of who decided. This row is the
-- operational switch an Analytics Admin flips from the Demand Engine page.
--
-- The environment variable stays as the deployment gate: the aggregation job
-- triggers sales only when both are on. Off by default, so applying this
-- migration never opens a sale by itself.
--
-- Turning the switch off stops new triggers only; a work whose
-- threshold_crossed_at is already set stays open, the same rule the
-- aggregation job keeps.
--
-- No begin/commit: scripts/migrate.mjs wraps each file. Safe to run twice.

create table if not exists demand_sale_settings (
  id                      smallint    primary key default 1 check (id = 1),
  triggered_sale_enabled  boolean     not null default false,
  changed_by              text        references "user"(id) on delete set null,
  changed_at              timestamptz not null default now()
);

insert into demand_sale_settings (id) values (1) on conflict (id) do nothing;

-- Closed to the browser roles like every other table (0089).
alter table demand_sale_settings enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on demand_sale_settings;
    create policy artwall_app_all on demand_sale_settings for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
