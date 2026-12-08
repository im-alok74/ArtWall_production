import { runCron } from "@/lib/cron";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore } from "@/features/blockchain/outbox-store";
import { outboxChainConfig, viemOutboxChain } from "@/features/blockchain/outbox-chain";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Drains chain_outbox: submits due writes, tracks submitted ones to
 * confirmation, retries with backoff, dead-letters at max attempts. With the
 * contracts or the operator key not configured it does nothing (rows stay
 * queued, nothing is lost) and says so in the response.
 */
export async function GET(request: Request) {
  return runCron("chain-outbox", request, async () => {
    const cfg = outboxChainConfig();
    if (!cfg) return { processed: 0, skipped: "chain not configured" };
    const r = await runOutbox(pgOutboxStore(), await viemOutboxChain(cfg), new Date());
    return { processed: r.submitted + r.confirmed, ...r };
  });
}
