-- 0134: works a Content Admin has picked for the homepage hero.
--
-- The hero's backdrops used to be the newest public listings, so whatever was
-- uploaded last (test uploads included) became the first picture a visitor
-- saw. The hero is now curated: a Content Admin (Bible §24 Part 1) features
-- a work here, and the page only falls back to a safe set when nothing is
-- featured. The eligibility rule itself lives in the app
-- (features/home/hero-selection.ts) and is checked on every read, so a
-- featured work that is later blocked, unpublished or loses its image drops
-- out without anyone having to remember to unfeature it.
--
-- A table rather than a column on artworks: the artist edits their artwork
-- row, and a staff pick is not theirs to set or see. One row per work; the
-- row going away is the unfeature, and the audit log keeps the history.
--
-- No begin/commit: scripts/migrate.mjs wraps each file. Safe to run twice.

create table if not exists homepage_features (
  artwork_id  text        primary key references artworks(id) on delete cascade,
  featured_by text        references "user"(id) on delete set null,
  featured_at timestamptz not null default now()
);

create index if not exists homepage_features_featured_by_idx on homepage_features (featured_by);
create index if not exists homepage_features_featured_at_idx on homepage_features (featured_at desc);

-- Closed to the browser roles like every other table (0089).
alter table homepage_features enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on homepage_features;
    create policy artwall_app_all on homepage_features for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
