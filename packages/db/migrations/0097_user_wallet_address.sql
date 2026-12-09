-- 0097: a buyer's linked wallet.
--
-- artist_profiles.wallet_address (0013) is the only place a proven wallet lives, so a plain
-- buyer, who has no artist profile, cannot link one. The sale hands the artwork to the buyer's
-- wallet on chain, so the profile table (keyed by the auth uuid, deleted with the user) gets
-- the same column. Set only by the wallet-link route after a signed challenge.

alter table "user" add column if not exists wallet_address text;
