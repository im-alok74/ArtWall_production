-- 0118: transaction_eligible follows canSecondarySell again (Bible §2, §6, rules 7, 10, 27).
--
-- The gate changed: a secondary sale needs approved blockchain provenance, not
-- just a COA. The §2 matrix allows secondary for "Any" COA once provenance is
-- approved and refuses a holographic COA with no blockchain record (rule 7:
-- holographic COA is not blockchain provenance). The view still read "COA
-- issued" (0052, 0104), so the trust panel could call a work eligible that the
-- engine refuses.
--
-- Now: published AND artist identity verified AND provenance level >= 3
-- (P3: the commitment is confirmed on chain; P4: minted), read from
-- artwork_provenance_levels so both views share one ladder.
--
-- Same columns in the same order, so create or replace keeps every reader.

begin;

create or replace view artwork_transaction_eligibility as
select
  a.id as artwork_id,
  (
    a.lifecycle_status = 'published'
    and u.identity_verified = true
    and coalesce(p.provenance_level, 0) >= 3
  ) as transaction_eligible
from artworks a
join "user" u on u.id = a."userId"
left join artwork_provenance_levels p on p.artwork_id = a.id;

commit;
