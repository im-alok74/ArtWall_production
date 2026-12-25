import "server-only";

import { newId } from "@/features/physical-wall/actions/shared";
import { getSql } from "@/lib/db";
import type { OutboxRow, OutboxStore } from "@/features/blockchain/outbox-core";
import { ARTWORK_CHAIN_KINDS, pauseLiveShowsForChainFailure } from "@/features/exhibitions/chain-failure";

/**
 * Enqueue a chain write. Call it inside the SAME transaction as the business
 * change (pass that transaction's `query` function) so the two commit or roll
 * back together. `idempotencyKey` is the on-chain id (saleId, exhibition id,
 * token id): enqueueing the same one twice returns the existing row's id.
 */
export async function enqueueChainWrite(
  query: (text: string, params: unknown[]) => Promise<unknown[]>,
  input: { idempotencyKey: string; kind: string; payload: unknown; dependsOn?: readonly string[] },
): Promise<string> {
  const id = newId("cob");
  const rows = (await query(
    `insert into chain_outbox (id, idempotency_key, kind, payload, depends_on)
     values ($1, $2, $3, $4::jsonb, $5::text[])
     on conflict (idempotency_key) do update set idempotency_key = excluded.idempotency_key
     returning id`,
    [id, input.idempotencyKey, input.kind, JSON.stringify(input.payload), input.dependsOn?.length ? [...input.dependsOn] : null],
  )) as { id: string }[];
  return rows[0].id;
}

type Raw = {
  id: string;
  idempotency_key: string;
  kind: string;
  payload: unknown;
  status: OutboxRow["status"];
  attempts: number;
  tx_hash: string | null;
  submitted_at: string | null;
};

const toRow = (r: Raw): OutboxRow => ({
  id: r.id,
  idempotencyKey: r.idempotency_key,
  kind: r.kind,
  payload: r.payload,
  status: r.status,
  attempts: Number(r.attempts),
  txHash: r.tx_hash,
  submittedAt: r.submitted_at ? new Date(r.submitted_at) : null,
});

const COLS = "id, idempotency_key, kind, payload, status, attempts, tx_hash, submitted_at";

export function pgOutboxStore(): OutboxStore {
  const sql = getSql();
  return {
    // A claim goes stale after 10 minutes (worker died mid-flight) and is re-taken;
    // FOR UPDATE SKIP LOCKED keeps two overlapping runs on disjoint rows.
    // 0106: a row with depends_on waits (spending no attempt) until every row it names is confirmed.
    async claimDue(now, limit, kinds) {
      const rows = (await sql.query(
        `update chain_outbox set claimed_at = $1::timestamptz, updated_at = now()
         where id in (
           select c.id from chain_outbox c
           where c.status = 'pending' and c.next_attempt_at <= $1::timestamptz
             and (c.claimed_at is null or c.claimed_at < $1::timestamptz - interval '10 minutes')
             and ($3::text[] is null or c.kind = any($3::text[]))
             and not exists (
               select 1 from unnest(coalesce(c.depends_on, '{}'::text[])) as k(key)
               where not exists (select 1 from chain_outbox d where d.idempotency_key = k.key and d.status = 'confirmed'))
           order by c.created_at limit $2 for update of c skip locked)
         returning ${COLS}`,
        [now.toISOString(), limit, kinds ? [...kinds] : null],
      )) as Raw[];
      return rows.map(toRow);
    },
    async listSubmitted(limit) {
      const rows = (await sql.query(
        `select ${COLS} from chain_outbox where status = 'submitted' order by submitted_at limit $1`,
        [limit],
      )) as Raw[];
      return rows.map(toRow);
    },
    async markSubmitted(id, txHash, now) {
      await sql.query(
        `update chain_outbox set status = 'submitted', tx_hash = $2, submitted_at = $3::timestamptz,
           claimed_at = null, last_error = null, updated_at = now() where id = $1`,
        [id, txHash, now.toISOString()],
      );
    },
    // §14: confirming the registration of a committed artwork redeems its v2 commitment, so
    // trust and canExhibit see it on chain (status 'minted' needs the tx hash: 0029), and writes
    // its "minted" provenance event. Same statement as the confirm. A row confirmed as already applied has no tx hash; the
    // indexer marks that commitment from the ArtworkRegistered log instead.
    async markConfirmed(id, now, blockNumber) {
      await sql.query(
        `with c as (
           update chain_outbox set status = 'confirmed', confirmed_at = $2::timestamptz, block_number = $3,
             claimed_at = null, updated_at = now() where id = $1
           returning kind, payload, tx_hash
         ), redeemed as (
           update mint_commitments m set status = 'minted', mint_tx_hash = c.tx_hash
             from c
            where c.kind in ('artwork_register', 'artwork_register_proof') and c.tx_hash is not null
              and m.artwork_id = c.payload->>'artworkId' and m.leaf_version = 2
              and m.token_id = c.payload->>'tokenId' and m.status <> 'minted'
           returning m.id, m.artwork_id, m.token_id, c.tx_hash
         )
         -- Rule 43: the commitment is redeemed on chain, so provenance records "minted" now (once:
         -- only a commitment that was not yet minted reaches here).
         insert into provenance_events (id, artwork_id, event_type, label, metadata, tx_hash)
         select 'prov_' || substr(md5(r.id || ':minted'), 1, 20), r.artwork_id, 'minted', 'Registered on chain',
                jsonb_build_object('mintCommitmentId', r.id, 'tokenId', r.token_id), r.tx_hash
           from redeemed r
         on conflict (id) do nothing`,
        [id, now.toISOString(), blockNumber],
      );
    },
    async markRetry(id, attempts, nextAttemptAt, error) {
      await sql.query(
        `update chain_outbox set status = 'pending', attempts = $2, next_attempt_at = $3::timestamptz,
           last_error = $4, claimed_at = null, tx_hash = null, submitted_at = null, updated_at = now()
         where id = $1`,
        [id, attempts, nextAttemptAt.toISOString(), error.slice(0, 500)],
      );
    },
    // Bible §136: a dead artwork registration means the artwork has no
    // on-chain record, so any live physical show holding it is paused.
    async markDead(id, attempts, error) {
      const rows = (await sql.query(
        `update chain_outbox set status = 'dead', attempts = $2, last_error = $3, claimed_at = null,
           updated_at = now() where id = $1
         returning kind, payload->>'artworkId' as artwork_id`,
        [id, attempts, error.slice(0, 500)],
      )) as { kind: string; artwork_id: string | null }[];
      const dead = rows[0];
      if (dead && ARTWORK_CHAIN_KINDS.has(dead.kind) && dead.artwork_id) {
        await pauseLiveShowsForChainFailure((text, params) => sql.query(text, params), {
          artworkIds: [dead.artwork_id],
          reason: `${dead.kind} write failed (${error.slice(0, 200)})`,
        });
      }
    },
  };
}
