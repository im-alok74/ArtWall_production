-- 0095: tag scans no longer keep visitor data.
--
-- A scan row now means only "this tag was verified at this time". The app stopped
-- writing ip_address and user_agent; this clears what older scans stored.
-- location was never written. The rows themselves stay: the binding level (B3)
-- counts them.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

update art_tag_scans
set ip_address = null, user_agent = null, location = null
where ip_address is not null or user_agent is not null or location is not null;
