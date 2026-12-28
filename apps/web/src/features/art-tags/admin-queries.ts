import "server-only";

import { getSql } from "@/lib/db";
import { nfcUidCommitment, tokenIdFor } from "@/features/blockchain/sale-chain";
import {
  isTampered,
  likePattern,
  maskEmail,
  searchTerms,
  TAGS_PER_PAGE,
  TAMPER_REASONS,
  TAMPER_WINDOW_MS,
  type TagSearch,
} from "@/features/art-tags/admin-logic";

/**
 * Reads for the Blockchain Admin NFC manager. The pages that call these gate
 * on blockchain_admin / super_admin first. Key material never leaves the
 * database through here: only whether a key reference exists.
 */

export interface TagListRow {
  id: string;
  tagType: string;
  tagUid: string;
  bindingStatus: string;
  bindingLevel: number | null;
  scanCount: number;
  replacedByTagId: string | null;
  createdAt: Date;
  artworkId: string | null;
  artworkTitle: string | null;
  artistName: string | null;
  tamperScans24h: number;
  tampered: boolean;
}

/** A chip whose hash only the Safe can work with: no CHAIN_NFC_HASH_KEY, no hash. */
function chainHashKey(): string | null {
  const key = process.env.CHAIN_NFC_HASH_KEY ?? "";
  return key.length >= 32 ? key : null;
}

export function nfcChainHash(tagUid: string): `0x${string}` | null {
  const key = chainHashKey();
  return key ? nfcUidCommitment(tagUid, key) : null;
}

const sinceWindow = (now: Date) => new Date(now.getTime() - TAMPER_WINDOW_MS);

export async function searchTags(search: TagSearch, now = new Date()): Promise<{ rows: TagListRow[]; total: number }> {
  const terms = searchTerms(search.q);
  const offset = (search.page - 1) * TAGS_PER_PAGE;
  const rows = await getSql().query<{
    id: string;
    tag_type: string;
    tag_uid: string;
    binding_status: string;
    binding_level: number | null;
    scan_count: number;
    replaced_by_tag_id: string | null;
    created_at: Date;
    artwork_id: string | null;
    artwork_title: string | null;
    artist_name: string | null;
    tamper_24h: number;
    total: number;
  }>(
    `select t.id, t.tag_type, t.tag_uid, t.binding_status, t.binding_level, t.scan_count,
            t.replaced_by_tag_id, t.created_at,
            a.id as artwork_id, a.title as artwork_title,
            coalesce(ap."displayName", u.name) as artist_name,
            (select count(*)::int from art_tag_scans s
              where s.tag_id = t.id and not s.verified and s.reason = any($7::text[]) and s.scanned_at >= $8::timestamptz) as tamper_24h,
            count(*) over ()::int as total
       from art_tags t
       left join artworks a on a.id = coalesce(t.artwork_id, t.revoked_artwork_id)
       left join artist_profiles ap on ap."userId" = a."userId"
       left join "user" u on u.id = a."userId"
      where ($1::text is null or t.binding_status = $1::text)
        and ($2::text is null
             or t.id = $2::text
             or a.id = $2::text
             or ($3::text is not null and lower(t.tag_uid) = $3::text)
             or a.title ilike $4::text
             or ap."displayName" ilike $4::text
             or ap.handle ilike $4::text)
      order by t.created_at desc, t.id
      limit $5::int offset $6::int`,
    [
      search.status ?? null,
      terms?.text ?? null,
      terms?.uid ?? null,
      terms ? likePattern(terms.text) : null,
      TAGS_PER_PAGE,
      offset,
      [...TAMPER_REASONS],
      sinceWindow(now),
    ],
  );
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((r) => ({
      id: r.id,
      tagType: r.tag_type,
      tagUid: r.tag_uid,
      bindingStatus: r.binding_status,
      bindingLevel: r.binding_level,
      scanCount: r.scan_count,
      replacedByTagId: r.replaced_by_tag_id,
      createdAt: r.created_at,
      artworkId: r.artwork_id,
      artworkTitle: r.artwork_title,
      artistName: r.artist_name,
      tamperScans24h: r.tamper_24h,
      tampered: isTampered(r.tamper_24h),
    })),
  };
}

export interface TagScanRow {
  id: string;
  scannedAt: Date;
  verified: boolean;
  reason: string | null;
}

export interface PendingSafeActionRow {
  id: string;
  status: string;
  contract: string;
  functionSig: string;
  args: Record<string, unknown>;
  calldata: string;
  reason: string;
  createdAt: Date;
}

export interface TagDetail {
  id: string;
  tagType: string;
  tagUid: string;
  bindingStatus: string;
  bindingLevel: number | null;
  hasKeyReference: boolean;
  sunCounter: number | null;
  scanCount: number;
  createdAt: Date;
  boundAt: Date | null;
  revokedAt: Date | null;
  revokedReason: string | null;
  replacedByTagId: string | null;
  replacesTagId: string | null;
  /** The work the tag is on, or was on when it was revoked. */
  artwork: { id: string; title: string; boundNow: boolean } | null;
  artist: { name: string; handle: string | null } | null;
  /** §A13: who holds the work now, with the address masked. */
  owner: { label: string; name: string; email: string | null } | null;
  chain: { tokenId: string; hash: string | null; outbox: { status: string; attempts: number; lastError: string | null; txHash: string | null } | null } | null;
  scans: TagScanRow[];
  scanTotal: number;
  tamperScans24h: number;
  tampered: boolean;
  safeActions: PendingSafeActionRow[];
}

/** Scan history shown on the detail page, newest first. */
export const SCAN_HISTORY_LIMIT = 500;

export async function getTagDetail(tagId: string, now = new Date()): Promise<TagDetail | null> {
  const sql = getSql();
  const [t] = await sql.query<{
    id: string;
    tag_type: string;
    tag_uid: string;
    binding_status: string;
    binding_level: number | null;
    has_key_reference: boolean;
    sun_counter_last_seen: number | null;
    scan_count: number;
    created_at: Date;
    bound_at: Date | null;
    revoked_at: Date | null;
    revoked_reason: string | null;
    replaced_by_tag_id: string | null;
    replaces_tag_id: string | null;
    bound_artwork_id: string | null;
    artwork_id: string | null;
    title: string | null;
    artist_user_id: string | null;
    artist_display_name: string | null;
    artist_handle: string | null;
    artist_user_name: string | null;
    artist_email: string | null;
  }>(
    `select t.id, t.tag_type, t.tag_uid, t.binding_status, t.binding_level,
            (t.key_reference is not null) as has_key_reference,
            t.sun_counter_last_seen, t.scan_count, t.created_at, t.bound_at,
            t.revoked_at, t.revoked_reason, t.replaced_by_tag_id,
            (select r.id from art_tags r where r.replaced_by_tag_id = t.id limit 1) as replaces_tag_id,
            t.artwork_id as bound_artwork_id,
            a.id as artwork_id, a.title, a."userId" as artist_user_id,
            ap."displayName" as artist_display_name, ap.handle as artist_handle,
            u.name as artist_user_name, u.email as artist_email
       from art_tags t
       left join artworks a on a.id = coalesce(t.artwork_id, t.revoked_artwork_id)
       left join artist_profiles ap on ap."userId" = a."userId"
       left join "user" u on u.id = a."userId"
      where t.id = $1`,
    [tagId],
  );
  if (!t) return null;

  const artworkId = t.artwork_id;
  const [scans, [counts], buyer, safeActions] = await Promise.all([
    sql.query<{ id: string; scanned_at: Date; verified: boolean; reason: string | null }>(
      `select id, scanned_at, verified, reason from art_tag_scans where tag_id = $1 order by scanned_at desc, id limit $2::int`,
      [tagId, SCAN_HISTORY_LIMIT],
    ),
    sql.query<{ total: number; tamper: number }>(
      `select count(*)::int as total,
              (count(*) filter (where not verified and reason = any($2::text[]) and scanned_at >= $3::timestamptz))::int as tamper
         from art_tag_scans where tag_id = $1`,
      [tagId, [...TAMPER_REASONS], sinceWindow(now)],
    ),
    artworkId
      ? sql.query<{ name: string; email: string }>(
          `select u.name, u.email
             from order_items oi
             join seller_orders so on so.id = oi.seller_order_id
             join orders o on o.id = oi.order_id
             join "user" u on u.id = o.buyer_id
            where oi.artwork_id = $1 and so.status in ('paid', 'processing', 'shipped', 'delivered', 'completed')
            order by oi.created_at desc
            limit 1`,
          [artworkId],
        )
      : Promise.resolve([]),
    sql.query<{
      id: string;
      status: string;
      contract: string;
      function_sig: string;
      args: Record<string, unknown>;
      calldata: string;
      reason: string;
      created_at: Date;
    }>(
      `select id, status, contract, function_sig, args, calldata, reason, created_at
         from pending_safe_actions where subject_type = 'art_tag' and subject_id = $1 order by created_at desc`,
      [tagId],
    ),
  ]);

  let owner: TagDetail["owner"] = null;
  if (buyer[0]) owner = { label: "Collector", name: buyer[0].name, email: maskEmail(buyer[0].email) };
  else if (t.artist_user_id) owner = { label: "Artist (no sale yet)", name: t.artist_user_name ?? "", email: maskEmail(t.artist_email) };

  let chain: TagDetail["chain"] = null;
  if (artworkId && t.tag_type === "nfc") {
    const tokenId = tokenIdFor(artworkId);
    const hash = nfcChainHash(t.tag_uid);
    let outbox: NonNullable<TagDetail["chain"]>["outbox"] = null;
    if (hash) {
      const [row] = await sql.query<{ status: string; attempts: number; last_error: string | null; tx_hash: string | null }>(
        `select status, attempts, last_error, tx_hash from chain_outbox where idempotency_key = $1`,
        [`nfc:${tokenId}:${hash}`],
      );
      if (row) outbox = { status: row.status, attempts: row.attempts, lastError: row.last_error, txHash: row.tx_hash };
    }
    chain = { tokenId, hash, outbox };
  }

  const tamper = counts?.tamper ?? 0;
  return {
    id: t.id,
    tagType: t.tag_type,
    tagUid: t.tag_uid,
    bindingStatus: t.binding_status,
    bindingLevel: t.binding_level,
    hasKeyReference: t.has_key_reference,
    sunCounter: t.sun_counter_last_seen,
    scanCount: t.scan_count,
    createdAt: t.created_at,
    boundAt: t.bound_at,
    revokedAt: t.revoked_at,
    revokedReason: t.revoked_reason,
    replacedByTagId: t.replaced_by_tag_id,
    replacesTagId: t.replaces_tag_id,
    artwork: artworkId ? { id: artworkId, title: t.title ?? "", boundNow: t.bound_artwork_id === artworkId } : null,
    artist: t.artist_user_id
      ? { name: t.artist_display_name ?? t.artist_user_name ?? "", handle: t.artist_handle }
      : null,
    owner,
    chain,
    scans: scans.map((s) => ({ id: s.id, scannedAt: s.scanned_at, verified: s.verified, reason: s.reason })),
    scanTotal: counts?.total ?? 0,
    tamperScans24h: tamper,
    tampered: isTampered(tamper),
    safeActions: safeActions.map((a) => ({
      id: a.id,
      status: a.status,
      contract: a.contract,
      functionSig: a.function_sig,
      args: a.args,
      calldata: a.calldata,
      reason: a.reason,
      createdAt: a.created_at,
    })),
  };
}
