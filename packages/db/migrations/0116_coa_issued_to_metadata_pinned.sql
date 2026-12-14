-- An issued certificate can be prepared for minting.
--
-- Before this, an off-chain certificate issued in the studio ('issued') could
-- only ever be revoked: the guard (0029) froze metadataUri / metadataCid /
-- imageCid / metadataSha256 the moment a certificate left 'draft', and allowed
-- no 'issued' -> 'metadata_pinned' move. The mint-voucher route needs a pinned
-- metadata URI, so no certificate issued from the studio could ever be minted
-- (Bible §14: Base L2 NFT path).
--
-- Now: 'issued' -> 'metadata_pinned' is allowed exactly once, and on that move
-- only, the four metadata columns may go from NULL to a value. Everything the
-- certificate already stands for stays frozen: artwork, edition, metadata_hash
-- (the /verify slug and the content_hash embedded in the pinned JSON),
-- version and issued_at. A value that is already set can never change.

create or replace function coa_certificates_guard() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  erasing text;
  k text;
  frozen text[] := '{}';
  preparing boolean;
begin
  if tg_op = 'DELETE' then
    erasing := artwall_erasing_user();
    if old.status = 'draft'
       or (erasing is not null and (
             old.user_id = erasing
             or exists (select 1 from artworks a where a.id = old.artwork_id and a."userId" = erasing))) then
      return old;
    end if;
    raise exception 'coa_certificates %: a % certificate cannot be deleted', old.id, old.status
      using errcode = 'restrict_violation';
  end if;

  if old.status = 'revoked' then
    raise exception 'coa_certificates %: a revoked certificate cannot be changed', old.id
      using errcode = 'restrict_violation';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'draft'           and new.status in ('issued', 'metadata_pinned', 'revoked'))
    or (old.status = 'issued'          and new.status in ('metadata_pinned', 'revoked'))
    or (old.status = 'metadata_pinned' and new.status in ('minting', 'revoked'))
    or (old.status = 'minting'         and new.status in ('minted', 'failed', 'metadata_pinned', 'revoked'))
    or (old.status = 'failed'          and new.status in ('metadata_pinned', 'revoked'))
    or (old.status = 'minted'          and new.status = 'revoked')
  ) then
    raise exception 'coa_certificates %: status % -> % is not allowed', old.id, old.status, new.status
      using errcode = 'check_violation';
  end if;

  preparing := old.status = 'issued' and new.status = 'metadata_pinned';

  if old.status <> 'draft' then
    frozen := frozen || array['artwork_id', 'edition_id', 'metadata_hash', 'version'];
    -- The metadata columns: frozen, except NULL -> value on the one prepare move.
    foreach k in array array['metadataSha256', 'metadataUri', 'metadataCid', 'imageCid'] loop
      if not (preparing and to_jsonb(old) -> k = 'null'::jsonb) then
        frozen := frozen || k;
      end if;
    end loop;
  end if;
  if old.issued_at is not null then
    frozen := frozen || array['issued_at'];
  end if;
  if old.status = 'minted' then
    frozen := frozen || array['txHash', 'tokenId', 'chainId', 'contractAddr', 'mintedAt', 'mintNonce'];
  end if;

  foreach k in array frozen loop
    if to_jsonb(new) -> k is distinct from to_jsonb(old) -> k then
      raise exception 'coa_certificates %: "%" cannot change once the certificate is %', old.id, k, old.status
        using errcode = 'restrict_violation';
    end if;
  end loop;

  return new;
end $$;
