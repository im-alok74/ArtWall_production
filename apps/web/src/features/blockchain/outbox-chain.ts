import "server-only";

import { createWalletClient, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { LocalAccount } from "viem";
import { TransactionReceiptNotFoundError } from "viem";

import { chainFor, publicClientFor, resilientTransport, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { AlreadyAppliedError, type OutboxChain } from "@/features/blockchain/outbox-core";
import { isAlreadyApplied, prepareCall, type ContractAddresses } from "@/features/blockchain/outbox-calls";
import { kmsAccount } from "@/features/blockchain/kms-signer";
import { awsKmsSigner } from "@/features/blockchain/kms-signer-aws";

export type OperatorSigner = { kind: "kms"; keyId: string } | { kind: "key"; privateKey: Hex };

/**
 * Env:
 *   ARTWORK_REGISTRY_ADDRESS, REVENUE_DISTRIBUTOR_ADDRESS  (from deployments/<chainid>.json)
 *   CHAIN_OPERATOR_KMS_KEY_ID    AWS KMS key (ECC_SECG_P256K1) holding the operator role; preferred.
 *   CHAIN_OPERATOR_PRIVATE_KEY   raw key, testnet only; ignored when the KMS key id is set.
 *
 * The raw-key path is the same trust boundary the mint signer uses today and is refused on
 * Base mainnet (see operatorAccount): a mainnet operator must be KMS-held (Phase 0 D-6).
 */
export function outboxChainConfig(): { addresses: ContractAddresses; signer: OperatorSigner } | null {
  const artworkRegistry = process.env.ARTWORK_REGISTRY_ADDRESS as Address | undefined;
  const revenueDistributor = process.env.REVENUE_DISTRIBUTOR_ADDRESS as Address | undefined;
  if (!artworkRegistry || !revenueDistributor) return null;
  const keyId = process.env.CHAIN_OPERATOR_KMS_KEY_ID;
  const privateKey = process.env.CHAIN_OPERATOR_PRIVATE_KEY as Hex | undefined;
  const signer: OperatorSigner | null = keyId ? { kind: "kms", keyId } : privateKey ? { kind: "key", privateKey } : null;
  return signer ? { addresses: { artworkRegistry, revenueDistributor }, signer } : null;
}

export async function operatorAccount(signer: OperatorSigner, chainId: number = DEFAULT_CHAIN_ID): Promise<LocalAccount> {
  if (signer.kind === "kms") return kmsAccount(awsKmsSigner(signer.keyId));
  if (chainId === 8453) throw new Error("Base mainnet requires CHAIN_OPERATOR_KMS_KEY_ID; a raw operator key is not allowed there");
  return privateKeyToAccount(signer.privateKey);
}

export async function viemOutboxChain(
  cfg: { addresses: ContractAddresses; signer: OperatorSigner },
  chainId: number = DEFAULT_CHAIN_ID,
): Promise<OutboxChain> {
  const publicClient = publicClientFor(chainId);
  const account = await operatorAccount(cfg.signer, chainId);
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
