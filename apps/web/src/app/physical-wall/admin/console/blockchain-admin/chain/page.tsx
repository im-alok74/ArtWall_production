import type { Metadata } from "next";
import { desc, eq, inArray, or, and, gt, sql } from "drizzle-orm";

import { attention, chainWiring } from "@/features/blockchain-admin/chain-queue";
import { RetryChainWriteButton } from "@/features/blockchain-admin/retry-button";
import { Page, Stat, Table } from "@/features/blockchain-admin/ui";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { db } from "@/lib/db/index";
import { chainIndexCursor, chainOutbox } from "@/lib/db/schema";

export const metadata: Metadata = { title: "Chain writes", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const short = (s: string | null, n = 120) => (s ? (s.length > n ? `${s.slice(0, n)}…` : s) : "—");

export default async function ChainWritesPage() {
  await requireAnyAdminRolePage(["blockchain_admin"], "/physical-wall/admin/console/blockchain-admin/chain");

  const [counts, open, recent, cursor] = await Promise.all([
    db.select({ status: chainOutbox.status, n: sql<number>`count(*)::int` }).from(chainOutbox).groupBy(chainOutbox.status),
    // Everything not finished: dead, retrying, in flight. Confirmed rows are the "recent" table below.
    db
      .select()
      .from(chainOutbox)
      .where(or(inArray(chainOutbox.status, ["dead", "submitted"]), and(eq(chainOutbox.status, "pending"), gt(chainOutbox.attempts, 0))))
      .orderBy(desc(chainOutbox.updatedAt))
      .limit(100),
    db.select().from(chainOutbox).where(eq(chainOutbox.status, "confirmed")).orderBy(desc(chainOutbox.confirmedAt)).limit(20),
    db.select().from(chainIndexCursor).where(eq(chainIndexCursor.name, "chain")).limit(1),
  ]);

  const now = new Date();
  const by = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  const wiring = chainWiring(process.env);
  const rows = open.map((r) => ({ ...r, flag: attention(r, now) }));

  return (
    <Page
      title="Chain writes"
      scope="Read-only view of the on-chain write queue (chain_outbox) and the event indexer, plus one action: Retry on a dead write, which requeues it and is recorded in the audit log. Wiring shows whether settings are present, never their values."
    >
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Pending" value={by("pending")} />
        <Stat label="Submitted" value={by("submitted")} />
        <Stat label="Confirmed" value={by("confirmed")} />
        <Stat label="Dead (needs you)" value={by("dead")} />
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Queueing sales" value={wiring.outboxFlag ? "on" : "off"} />
        <Stat label="Contracts set" value={wiring.contractsConfigured ? "yes" : "no"} />
        <Stat label="Operator signer" value={wiring.signer} />
        <Stat label="Indexer block" value={cursor[0] ? Number(cursor[0].lastBlock).toLocaleString("en-IN") : wiring.indexerConfigured ? "not started" : "not set up"} />
      </div>

      <Table
        title="Needs attention"
        head={["Kind", "State", "Attempts", "Last error", "Tx", "Updated", ""]}
        empty="Nothing is dead, retrying or in flight."
        rows={rows.map((r) => [
          r.kind,
          r.flag ?? r.status,
          r.attempts,
          <span key="e" title={r.lastError ?? undefined}>{short(r.lastError)}</span>,
          <span key="t" className="font-mono text-xs">{short(r.txHash, 14)}</span>,
          new Date(r.updatedAt).toLocaleString("en-IN"),
          r.status === "dead" ? <RetryChainWriteButton key="b" id={r.id} /> : "",
        ])}
      />

      <Table
        title="Recently confirmed"
        head={["Kind", "Block", "Tx", "Confirmed"]}
        empty="No chain writes confirmed yet."
        rows={recent.map((r) => [
          r.kind,
          r.blockNumber ?? "—",
          <span key="t" className="font-mono text-xs">{short(r.txHash, 14)}</span>,
          r.confirmedAt ? new Date(r.confirmedAt).toLocaleString("en-IN") : "—",
        ])}
      />
    </Page>
  );
}
