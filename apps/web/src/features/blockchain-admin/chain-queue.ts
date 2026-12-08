import { DEFAULT_OUTBOX_OPTIONS } from "@/features/blockchain/outbox-core";

/** What an admin needs to know about one chain_outbox row. */
export interface QueueRow {
  status: string;
  attempts: number;
  submittedAt: Date | null;
}

export type Attention = "dead" | "retrying" | "stuck";

/**
 * Which rows need a human. `dead` gave up (a revert or too many attempts) and only an
 * admin can requeue it; `retrying` has failed at least once and is waiting out its
 * backoff (worth a look if it stays); `stuck` was submitted but no receipt after the
 * same window the worker uses before it requeues, so the worker or RPC is unhealthy.
 */
export function attention(row: QueueRow, now: Date): Attention | null {
  if (row.status === "dead") return "dead";
  if (row.status === "pending" && row.attempts > 0) return "retrying";
  if (row.status === "submitted" && row.submittedAt && now.getTime() - row.submittedAt.getTime() >= DEFAULT_OUTBOX_OPTIONS.lostAfterMs) {
    return "stuck";
  }
  return null;
}

export interface ChainWiring {
  outboxFlag: boolean;
  contractsConfigured: boolean;
  signer: "kms" | "raw key" | "none";
  indexerConfigured: boolean;
}

/** Read-only view of how the chain path is wired. Reports presence only, never a value. */
export function chainWiring(env: Record<string, string | undefined>): ChainWiring {
  const contractsConfigured = Boolean(env.ARTWORK_REGISTRY_ADDRESS && env.REVENUE_DISTRIBUTOR_ADDRESS);
  const start = Number(env.CHAIN_INDEX_START_BLOCK);
  return {
    outboxFlag: env.CHAIN_OUTBOX_ENABLED === "true",
    contractsConfigured,
    signer: env.CHAIN_OPERATOR_KMS_KEY_ID ? "kms" : env.CHAIN_OPERATOR_PRIVATE_KEY ? "raw key" : "none",
    indexerConfigured: contractsConfigured && Number.isInteger(start) && start >= 0 && env.CHAIN_INDEX_START_BLOCK !== "",
  };
}
