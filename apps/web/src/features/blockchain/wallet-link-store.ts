import "server-only";

import { enqueueTransfersForLinkedWallet } from "@/features/blockchain/sale-chain-enqueue";
import { inTransaction } from "@/features/physical-wall/actions/shared";

/**
 * Store a wallet whose ownership the caller has already proven (BC-2.11, see
 * src/lib/blockchain/wallet-link.ts), and in the same transaction queue the
 * transfer of every work the user bought before they had one (rule 30). The
 * wallet and its transfers commit or roll back together.
 *
 * Every user can link one (a buyer has no artist profile); an artist's profile
 * keeps it too, for mint vouchers and royalties.
 */
export async function saveLinkedWallet(userId: string, walletAddress: string): Promise<{ transfersQueued: number }> {
  return inTransaction(async (client) => {
    await client.query(`update "user" set wallet_address = $2, "updatedAt" = now() where id = $1`, [userId, walletAddress]);
    await client.query(`update artist_profiles set wallet_address = $2, "updatedAt" = now() where "userId" = $1`, [userId, walletAddress]);
    return { transfersQueued: await enqueueTransfersForLinkedWallet(client, userId, walletAddress) };
  });
}
