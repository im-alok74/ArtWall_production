import "server-only";

import { createWalletClient, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TransactionReceiptNotFoundError } from "viem";

import { chainFor, publicClientFor, resilientTransport, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { AlreadyAppliedError, type OutboxChain } from "@/features/blockchain/outbox-core";
import { isAlreadyApplied, prepareCall, type ContractAddresses } from "@/features/blockchain/outbox-calls";

/**
 * Env:
 *   ARTWORK_REGISTRY_ADDRESS, REVENUE_DISTRIBUTOR_ADDRESS  (from deployments/<chainid>.json)
 *   CHAIN_OPERATOR_PRIVATE_KEY   the gateway key holding OPERATOR_ROLE on both contracts
 *
 * ponytail: the operator key is an env var, the same trust boundary the mint signer
 * uses today. The KMS signer (Phase 0 D-6) replaces `account` here; nothing else changes.
 */
export function outboxChainConfig(): { addresses: ContractAddresses; privateKey: Hex } | null {
  const artworkRegistry = process.env.ARTWORK_REGISTRY_ADDRESS as Address | undefined;
  const revenueDistributor = process.env.REVENUE_DISTRIBUTOR_ADDRESS as Address | undefined;
  const privateKey = process.env.CHAIN_OPERATOR_PRIVATE_KEY as Hex | undefined;
  if (!artworkRegistry || !revenueDistributor || !privateKey) return null;
  return { addresses: { artworkRegistry, revenueDistributor }, privateKey };
}

export function viemOutboxChain(
  cfg: { addresses: ContractAddresses; privateKey: Hex },
  chainId: number = DEFAULT_CHAIN_ID,
): OutboxChain {
  const publicClient = publicClientFor(chainId);
  const account = privateKeyToAccount(cfg.privateKey);
  const wallet = createWalletClient({ account, chain: chainFor(chainId), transport: resilientTransport(chainId) });

  return {
    async submit(row) {
      const call = prepareCall(row.kind, row.payload, cfg.addresses);
      try {
        // Simulate first: a contract that already has this id answers with its own
        // custom error, which is how a re-submission after a crash becomes a success.
        const { request } = await publicClient.simulateContract({
          account,
          address: call.address,
          abi: call.abi,
          functionName: call.functionName,
          args: call.args,
        } as never);
        return await wallet.writeContract(request as never);
      } catch (err) {
        if (isAlreadyApplied(err, call.alreadyAppliedErrors)) throw new AlreadyAppliedError();
        throw err;
      }
    },
    async receipt(txHash) {
      try {
        const r = await publicClient.getTransactionReceipt({ hash: txHash as Hex });
        return { status: r.status, blockNumber: Number(r.blockNumber) };
      } catch (err) {
        if (err instanceof TransactionReceiptNotFoundError) return null;
        throw err;
      }
    },
    async blockNumber() {
      return Number(await publicClient.getBlockNumber());
    },
  };
}
