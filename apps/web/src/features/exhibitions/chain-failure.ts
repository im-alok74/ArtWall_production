import "server-only";

/**
 * Bible §136: "Blockchain verify fails -> EXHIBITION PAUSED."
 *
 * Called by whatever learns that an artwork's on-chain record did not happen:
 * the chain outbox when an artwork registration is dead-lettered (it ran out
 * of attempts or its transaction reverted), and the reconcile-mints cron when
 * a legacy certificate mint comes back failed. Every live physical show that
 * holds one of the artworks is paused, and each move is written to
 * exhibition_transitions with the reason, all in one statement so a show is
 * never paused without its log row.
 *
 * Shows already waiting in `review` are paused too: they were about to go
 * live on the strength of a proof that has just failed. Virtual shows are left
 * alone, because they never needed chain approval (0079).
 *
 * Getting back is the §136 path: the owner asks to resume once the record is
 * fixed (paused -> review) and a curator admin approves it (review -> live).
 */

export type Query = (text: string, params: unknown[]) => Promise<unknown[]>;

/** Outbox kinds whose failure means an artwork has no on-chain record. */
export const ARTWORK_CHAIN_KINDS: ReadonlySet<string> = new Set(["artwork_register", "artwork_register_proof"]);

export async function pauseLiveShowsForChainFailure(
  query: Query,
  input: { artworkIds: readonly string[]; reason: string }
): Promise<string[]> {
  const artworkIds = [...new Set(input.artworkIds.filter(Boolean))];
  if (artworkIds.length === 0) return [];
  const note = `Blockchain verification failed: ${input.reason}`.slice(0, 500);

  const rows = (await query(
    `with targets as (
       select e.id, e.status
       from exhibitions e
       where e.kind = 'physical'
         and e.status in ('published', 'review')
         and exists (
           select 1 from exhibition_artworks ea
           where ea.exhibition_id = e.id and ea.artwork_id = any($1::text[])
         )
       for update of e
     ), paused as (
       update exhibitions e set status = 'paused', updated_at = now()
       from targets t
       where e.id = t.id
       returning e.id, t.status as from_status
     ), logged as (
       insert into exhibition_transitions (exhibition_id, from_status, to_status, actor_id, note)
       select id, from_status, 'paused', null, $2 from paused
     )
     select id from paused`,
    [artworkIds, note]
  )) as { id: string }[];
  return rows.map((r) => r.id);
}
