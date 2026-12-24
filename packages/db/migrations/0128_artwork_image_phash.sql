-- 0128: perceptual hash of each artwork image (Bible §112, anti-fraud L1).
--
-- §112: "L1 pHash ... L1+L2 are BLOCKING at listing." Cloudinary computes a
-- 64-bit perceptual hash of an uploaded image when asked (`phash=true`). The
-- server reads it back from Cloudinary's Admin API (never from the browser,
-- which could send any value) and keeps it here as 16 lowercase hex digits.
-- Publishing is refused when another artist's public work is within a small
-- Hamming distance, and the work goes to the moderation queue instead.
--
-- Null for works uploaded before this, or when Cloudinary could not be
-- reached: those publish as before (the check needs a hash to compare).
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table artworks add column if not exists image_phash text;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'artworks_image_phash_format') then
    alter table artworks
      add constraint artworks_image_phash_format check (image_phash is null or image_phash ~ '^[0-9a-f]{16}$');
  end if;
end
$do$;

-- The comparison runs over public works that have a hash; keep that set small to scan.
create index if not exists artworks_public_image_phash_idx
  on artworks ("userId", image_phash) where image_phash is not null and "isPublic";
