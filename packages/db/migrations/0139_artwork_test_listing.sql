-- 0139: an admin-only "test listing" flag on an artwork.
--
-- Bible §A4 puts an artwork's price between ₹500 and ₹50,00,000, so the team
-- has no way to run a real purchase end to end (pay, escrow, delivery,
-- release) without spending ₹500 plus shipping each time. A test listing is a
-- work a finance or super admin has flagged for exactly that:
--
--   * its price may go down to ₹1 (the ceiling is unchanged);
--   * checkout charges no shipping for it;
--   * it is left out of discovery, search, the sitemap, the homepage, related
--     works, public collections, the artist's public profile and the demand
--     scores, but its own /artwork/<id> page still works so it can be bought.
--
-- Default off, and only the admin action in
-- features/artworks/actions/test-listing.ts sets or clears it (audited in
-- pw_audit_log with before/after). The artist's own edit path never writes
-- these columns.
--
-- There is no price floor in the database to relax: artworks_price_paise_check
-- (0018) is only `>= 0`, and the ₹500 floor lives in the server action. So
-- nothing here changes for unflagged works.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table artworks add column if not exists is_test_listing boolean not null default false;

-- When it was turned on, for the admin list; cleared when it goes off. Who did
-- it is in pw_audit_log (actor, reason, before/after), deliberately not copied
-- here, so an admin's erasure request has one place to handle, not two.
alter table artworks add column if not exists test_listing_set_at timestamptz;

-- The admin list reads only flagged rows; almost every row is unflagged.
create index if not exists artworks_test_listing_idx
  on artworks (test_listing_set_at desc) where is_test_listing;
