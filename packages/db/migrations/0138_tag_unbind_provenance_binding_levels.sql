-- 0138: tag unbinds go in provenance, and unbound tags stop reading as bound.
--
-- 1. Rule 43 (provenance is append-only) and rule 15: unbindTag now writes an
--    'unbound' provenance event instead of silently clearing the binding.
--
-- 2. unbindTag used to clear artwork_id and bound_at but leave binding_status
--    at 'bound', so the row kept a non-zero binding_level with no artwork.
--    The action now sets 'provisioned'; this puts existing rows right the same
--    way (a provisioned tag keeps its KMS key reference or signed token).

alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled','royalty_updated',
                        'registration_requested','unbound'));

update art_tags set binding_status = 'provisioned'
 where binding_status = 'bound' and artwork_id is null;
