-- 0123: a paused exhibition goes back through review before it is live again.
--
-- Bible §136 failure policy: "binding invalid -> EXHIBITION PAUSED. Blockchain
-- verify fails -> PAUSED. Both restored -> REVIEW -> ACTIVE." Until now the
-- lifecycle (features/exhibitions/lifecycle.ts) let paused go straight back to
-- published, so a show taken down because its proof broke could be switched
-- back on without anyone checking that the proof was fixed.
--
-- This adds one stage, 'review': the owner says the problem is fixed, the app
-- re-runs the exhibition gate, and the show waits for a curator admin in the
-- existing review queue before it is live again. 'under_review' is not reused
-- because it means the first review of a new submission, before any slot is
-- matched; a show in 'review' is still hanging on its slot.
--
-- Because it is still on the wall, 'review' counts as live for 0094's one
-- live exhibition per slot rule, so that index is rebuilt with it included.
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table exhibitions drop constraint if exists exhibitions_status_check;
alter table exhibitions add constraint exhibitions_status_check
  check (status in (
    'draft', 'submitted', 'under_review', 'changes_requested', 'approved',
    'rejected', 'scheduled', 'installing', 'published', 'paused', 'review',
    'ending', 'ended', 'archived', 'cancelled', 'withdrawn'
  ));

drop index if exists exhibitions_one_live_per_slot;
create unique index exhibitions_one_live_per_slot
  on exhibitions (wall_slot_id)
  where wall_slot_id is not null
    and status in ('installing', 'published', 'paused', 'review', 'ending');
