-- 0127: demand-triggered sale thresholds (Patent Cluster 2, Bible §42-44).
--
-- An exhibited work is not for sale (Bible §14/§42) until its demand score
-- crosses a threshold; demand_aggregates.threshold_crossed_at (0045) records
-- that moment, and the cart, checkout and artwork page already read it. What
-- was missing is the threshold itself: nothing stored one, so the aggregation
-- job never set the column and the sale could never trigger.
--
-- A threshold is configured per venue, per art form (artworks.category), per
-- both, or as the platform default. The most specific row wins:
--   venue + art form  >  venue  >  art form  >  default
-- demand_threshold_for() is that rule, in one place, so the aggregation job
-- and the artwork page's label cannot disagree about which row applies.
--
-- Internal only (Bible §44): no public surface ever reads a threshold. The
-- artwork page gets a label ("High Interest" / "Almost Available" /
-- "Strong Demand"), never the number.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create table if not exists demand_thresholds (
  id text primary key,
  venue_id text references venues (id) on delete cascade,
  art_form text,
  -- Whole points, the same unit as demand_aggregates.score (DB-2.08: no floats).
  threshold integer not null check (threshold > 0),
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per (venue, art form) pair, the two nulls included: a second
-- platform default would make the lookup ambiguous.
create unique index if not exists demand_thresholds_scope_unique
  on demand_thresholds ((coalesce(venue_id, '')), (lower(coalesce(art_form, ''))));

-- The platform default. A placeholder until venues have their own baselines:
-- with the 0129 defaults it is roughly 17 signed QR scans, 8 verified NFC
-- taps, or a mix with inquiries and offers, inside a couple of weeks.
insert into demand_thresholds (id, venue_id, art_form, threshold, note)
values ('dth_default', null, null, 40, 'Platform default (0127). Placeholder until per-venue baselines exist.')
on conflict (id) do nothing;

-- The venue an artwork is exhibited at: through its exhibition's wall slot,
-- up the WallOS hierarchy (0050, 0079). A virtual exhibition has no slot, so a
-- work shown only virtually has no venue and gets an art-form or default row.
create or replace function demand_threshold_for(p_artwork_id text) returns integer
language sql stable as $$
  with art as (
    select a.category,
      (select b.venue_id
         from exhibition_artworks ea
         join exhibitions e on e.id = ea.exhibition_id
         join slots sl on sl.id = e.wall_slot_id
         join walls wl on wl.id = sl.wall_id
         join rooms_zones rz on rz.id = wl.room_zone_id
         join floors f on f.id = rz.floor_id
         join buildings b on b.id = f.building_id
        where ea.artwork_id = a.id
        order by e.updated_at desc
        limit 1) as venue_id
    from artworks a
    where a.id = p_artwork_id
  )
  select t.threshold
    from demand_thresholds t
    left join art on true
   where (t.venue_id is null or t.venue_id = art.venue_id)
     and (t.art_form is null or lower(t.art_form) = lower(art.category))
   order by (t.venue_id is not null) desc, (t.art_form is not null) desc
   limit 1
$$;

alter table demand_thresholds enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on demand_thresholds;
    create policy artwall_app_all on demand_thresholds for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
