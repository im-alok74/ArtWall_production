import { afterAll, describe, expect, it } from "vitest";

import { getSql } from "@/lib/db";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore, enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { outboxChainConfig, viemOutboxChain } from "@/features/blockchain/outbox-chain";
import { indexerConfig, viemIndexerChain } from "@/features/blockchain/indexer-chain";
import { pgIndexerStore } from "@/features/blockchain/indexer-store";
import { runIndexer } from "@/features/blockchain/indexer-core";
import { buildSaleChainWrites, buildTransferWrite, tokenIdFor } from "@/features/blockchain/sale-chain";
import { makeArtwork, makeUser, purgeTestData } from "@/test/fixtures";

/**
 * End to end against a LOCAL Postgres and a LOCAL chain (anvil) with the real
 * contracts deployed: outbox -> chain -> indexer -> provenance_events.
 * Skips unless the database host is localhost and the chain env is set, so it can
 * never touch a shared or production database. Env: see docs/runbooks/chain-testnet-deploy.md.
 */
const dbHost = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").hostname;
  } catch {
    return "";
  }
})();
const local = ["localhost", "127.0.0.1", "::1"].includes(dbHost);
const cfg = outboxChainConfig();
const idx = indexerConfig();
const enabled = local && !!cfg && !!idx && !!process.env.BASE_SEPOLIA_RPC_URL?.startsWith("http://127.0.0.1");

const mine = (n: number) =>
  fetch(process.env.BASE_SEPOLIA_RPC_URL!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: [`0x${n.toString(16)}`] }),
  });

let artworkId = "";

describe.skipIf(!enabled)("chain indexer (local postgres + anvil)", () => {
  afterAll(async () => {
    const sql = getSql();
    if (artworkId) {
      await sql.query(`delete from chain_outbox where payload->>'artworkId' = $1 or payload->>'artworkTokenId' = $2 or payload->>'tokenId' = $2`, [artworkId, tokenIdFor(artworkId)]);
    }
    await purgeTestData(); // also removes the provenance rows (that table is append-only for everyone else)
  });

  it("indexes a registered and settled sale exactly once", async () => {
    const user = await makeUser("artist");
    artworkId = await makeArtwork(user.id);
    const sql = getSql();
    const query = (text: string, params: unknown[]) => sql.query(text, params);
    const writes = buildSaleChainWrites(
      { orderItemId: `${artworkId}_oi`, artworkId, sellerId: "betest_seller", title: "Indexed", unitPricePaise: 1_000_00, platformFeePaise: 100_00, curatorFeePaise: 0 },
      400,
    );
    // Registered, then handed to a buyer wallet, then settled: the transfer must apply on the real registry.
    writes.splice(1, 0, buildTransferWrite(`${artworkId}_oi`, artworkId, "0x00000000000000000000000000000000000000d4"));
    for (const w of writes) await enqueueChainWrite(query, w);

    // Drive the outbox to confirmation (anvil mines on demand beyond automine).
    const chain = await viemOutboxChain(cfg!);
    for (let i = 0; i < 4; i++) {
      // `now` jumps past any retry backoff; the sleep outlasts viem's 4s block-number cache.
      await runOutbox(pgOutboxStore(), chain, new Date(Date.now() + i * 10 * 60_000));
      await mine(4);
      await new Promise((res) => setTimeout(res, 4_500));
    }
    const rows = await sql.query<{ status: string }>(`select status from chain_outbox where payload->>'artworkId' = $1 or payload->>'artworkTokenId' = $2 or payload->>'tokenId' = $2`, [artworkId, tokenIdFor(artworkId)]);
    expect(rows.map((r) => r.status)).toEqual(["confirmed", "confirmed", "confirmed"]);

    const run = () => runIndexer(pgIndexerStore(), viemIndexerChain(idx!.addresses), { startBlock: idx!.startBlock, newId: () => `betest_prov_${Math.random().toString(36).slice(2)}` });
    const first = await run();
    expect(first.inserted).toBe(3);

    const ev = await sql.query<{ event_type: string; tx_hash: string; log_index: number }>(
      `select event_type, tx_hash, log_index from provenance_events where artwork_id = $1 order by event_type`, [artworkId]);
    expect(ev.map((e) => e.event_type)).toEqual(["registered", "settled", "transferred"]);
    expect(ev.every((e) => /^0x[0-9a-f]{64}$/.test(e.tx_hash) && Number.isInteger(e.log_index))).toBe(true);

    // Second run: nothing new. Third run after losing the cursor: the unique index rejects every re-read row.
    expect((await run()).inserted).toBe(0);
    await sql.query(`delete from chain_index_cursor where name = 'chain'`, []);
    expect((await run()).inserted).toBe(0);
    const [{ n }] = await sql.query<{ n: number }>(`select count(*)::int as n from provenance_events where artwork_id = $1`, [artworkId]);
    expect(n).toBe(3);
  }, 120_000);
});
