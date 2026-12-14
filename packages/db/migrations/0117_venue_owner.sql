-- 0117: Venue Owner self-serve onboarding (Bible §12 WaaS, §35, Locked Rule 34).
--
-- The Bible's Venue Owner (Rajesh, a Jaipur cafe owner) lists his own walls.
-- Before this there was no venue owner role at all: venues came only from the
-- admin WallOS editor or a seed script.
--
-- 1. venue_role_assignments gains 'venue_owner'. Rule 34 (Wall Manager !=
--    Venue Owner) stays enforced the same way as Rule 35: roles are compared
--    exactly, never treated as satisfying each other.
-- 2. venues.waas_tier records the plan the owner chose (§12: Basic free +
--    2.5%, Pro Rs 999/mo + 5%, Enterprise Rs 4,999/mo + 8%). The rates
--    themselves stay in commission policy, not here.
-- 3. venues.created_by: who registered it (the audit log has the rest).
--
-- Additive; no existing row changes meaning.

begin;

alter table venue_role_assignments drop constraint if exists venue_role_assignments_role_check;
alter table venue_role_assignments add constraint venue_role_assignments_role_check
  check (role in ('venue_owner', 'wall_manager', 'wall_consultant'));

alter table venues add column if not exists waas_tier text not null default 'basic';
alter table venues drop constraint if exists venues_waas_tier_check;
alter table venues add constraint venues_waas_tier_check check (waas_tier in ('basic', 'pro', 'enterprise'));

alter table venues add column if not exists created_by text references "user"(id) on delete set null;

commit;
