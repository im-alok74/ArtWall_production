/**
 * Which chain the seeded on-chain rows (merkle roots, the "anchored" provenance
 * event) belong to. It is the chain the app is configured for,
 * NEXT_PUBLIC_DEFAULT_CHAIN_ID, defaulting to Base Sepolia as the app does
 * (src/lib/blockchain/chain.ts). The laptop demo runs a local Anvil (31337),
 * and its seed used to say "anchored on Base Sepolia" all the same.
 *
 * Plain .mjs so `node scripts/seed-demo.mjs` can load it with no bundler. The
 * names match chainName() in src/features/blockchain/chains.ts; a unit test
 * keeps the two in step.
 */
/** @type {Record<number, string>} */
const NAMES = {
  1: "Ethereum mainnet",
  137: "Polygon",
  8453: "Base",
  84532: "Base Sepolia (testnet)",
  31337: "Local test chain (Anvil)",
  11155111: "Sepolia (testnet)",
};

const DEFAULT_CHAIN_ID = 84532;

/**
 * The configured chain's id and readable name. Refuses a value that is not a chain id.
 * @param {Readonly<Record<string, string | undefined>>} [env]
 * @returns {{ id: number, name: string }}
 */
export function seedChain(env = process.env) {
  const raw = env.NEXT_PUBLIC_DEFAULT_CHAIN_ID?.trim();
  const id = raw ? Number(raw) : DEFAULT_CHAIN_ID;
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`NEXT_PUBLIC_DEFAULT_CHAIN_ID is not a chain id: "${raw}"`);
  }
  return { id, name: NAMES[id] ?? `chain ${id}` };
}

/**
 * The seeded provenance label for a commitment whose root is on chain.
 * @param {{ name: string }} chain
 */
export function anchoredLabel(chain) {
  return `Commitment anchored on ${chain.name}`;
}
