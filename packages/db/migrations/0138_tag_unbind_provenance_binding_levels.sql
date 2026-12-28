-- 0138: tag unbinds go in provenance, unbound tags stop reading as bound, and
-- binding_level follows the Bible's B-levels.
--
-- 1. Rule 43 (provenance is append-only) and rule 15: unbindTag now writes an
--    'unbound' provenance event instead of silently clearing the binding.
--
-- 2. unbindTag used to clear artwork_id and bound_at but leave binding_status
--    at 'bound', so the row kept a non-zero binding_level with no artwork.
--    The action now sets 'provisioned'; this puts existing rows right the same
--    way (a provisioned tag keeps its KMS key reference or signed token).
--
-- 3. Bible §11: B0 none, B1 ArtQR, B2 ArtTag NTAG424 DNA TT, B3 ArtFrame.
--    0052 gave a bound NFC tag B3 as soon as one SUN counter had been seen,
--    but B3 is the ArtFrame hardware tier, not "an NFC tag that was scanned".
--    A bound NTAG424 with its key reference is B2. art_tags.tag_type is only
--    'qr' or 'nfc' today, so nothing reaches B3 until ArtFrame tags exist.
--    A generated column's expression can't be replaced in place on every
--    Postgres we run, so the column is dropped and added again (nothing
--    depends on it; Postgres recomputes it for every row).

alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled','royalty_updated',
                        'registration_requested','unbound','tag_revoked','tag_replaced'));

update art_tags set binding_status = 'provisioned'
 where binding_status = 'bound' and artwork_id is null;

alter table art_tags drop constraint if exists art_tags_binding_level_check;
alter table art_tags drop column if exists binding_level;
alter table art_tags add column binding_level integer
  generated always as (
    case
      when binding_status = 'bound' and tag_type = 'nfc' and key_reference is not null then 2
      when binding_status = 'bound' then 1
      else 0
    end
  ) stored;
alter table art_tags add constraint art_tags_binding_level_check
  check (binding_level >= 0 and binding_level <= 3);
