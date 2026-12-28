// One-command laptop demo: local Supabase (sign-in), migrations, a local
// Anvil chain with all six contracts deployed, demo env, seeded accounts.
//
//   pnpm demo:up     set everything up (safe to re-run)
//   pnpm demo:start  start the app (low memory) + the background jobs (chain writes, indexer)
//   pnpm demo:down   stop Supabase and the chain (data kept)
//   pnpm demo:reset  stop and wipe the demo data
//
// See docs/runbooks/LOCAL-DEMO.md. Never touches production: every service
// the app would otherwise reach from apps/web/.env is overridden in
// apps/web/.env.development.local, which Next.js reads before .env in dev.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";

import {
  ANVIL_ACCOUNTS,
  CHAIN_ID,
  ENV_FILE,
  ENV_MARKER,
  ROOT,
  RPC_URL,
  STATE_DIR,
  SUPABASE_EXCLUDE,
  fail,
  has,
  log,
  parseEnv,
  readEnvFile,
  rpc,
  run,
  usingDockerFoundry,
  writeEnvFile,
} from "./lib.mjs";
import { deployContracts, ensureChain } from "./chain.mjs";
import { demoTagSecrets } from "../../apps/web/scripts/seed-tag-crypto.mjs";

async function main() {
  mkdirSync(STATE_DIR, { recursive: true });

  // ── 1. Preflight ──────────────────────────────────────────────────────────
  log("1/7", "checking Docker");
  if (!has("docker", ["info"])) {
    fail("Docker is not running. Start Docker Desktop, then run `pnpm demo:up` again.");
  }
  if (usingDockerFoundry()) log("1/7", "Foundry (anvil/forge) not found locally: using the Foundry Docker image");

  // ── 2. Local Supabase, lean ───────────────────────────────────────────────
  log("2/7", `starting local Supabase (Postgres + Auth only; excluded: ${SUPABASE_EXCLUDE.join(", ")})`);
  run("node", ["scripts/demo/supabase-start.mjs"]);
  const status = parseEnv(run("pnpm", ["exec", "supabase", "status", "-o", "env"], { capture: true }).stdout);
  const supabaseUrl = status.API_URL;
  const anonKey = status.ANON_KEY ?? status.PUBLISHABLE_KEY;
  const serviceKey = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY;
  const dbUrl = status.DB_URL;
  if (!supabaseUrl || !anonKey || !serviceKey || !dbUrl) {
    fail("could not read the local Supabase URL and keys from `supabase status -o env`.");
  }
  const dbHost = new URL(dbUrl).hostname;
  if (!["127.0.0.1", "localhost"].includes(dbHost)) fail(`refusing a non-local database host (${dbHost}).`);

  // ── 3. Migrations ─────────────────────────────────────────────────────────
  log("3/7", "applying database migrations to the local database");
  const dbEnv = { DATABASE_URL: dbUrl, DATABASE_URL_UNPOOLED: dbUrl };
  run("node", ["packages/db/scripts/migrate.mjs"], { env: dbEnv });

  // ── 4. Local chain + contracts ────────────────────────────────────────────
  log("4/7", `starting the local chain (Anvil, chain id ${CHAIN_ID}, ${RPC_URL})`);
  await ensureChain();
  log("4/7", "deploying the six contracts (skipped if already on this chain)");
  const deployed = await deployContracts();
  const startBlock = Number(await rpc("eth_blockNumber"));

  // ── 5. Demo env file ──────────────────────────────────────────────────────
  log("5/7", "writing apps/web/.env.development.local");
  const realEnv = readEnvFile(join(ROOT, "apps", "web", ".env"));
  const previous = readEnvFile(ENV_FILE);
  if (existsSync(ENV_FILE) && !readFileSync(ENV_FILE, "utf8").startsWith(ENV_MARKER)) {
    renameSync(ENV_FILE, `${ENV_FILE}.before-demo`);
    log("5/7", "your own .env.development.local was kept as .env.development.local.before-demo");
  }
  const keep = (k) => previous[k] || undefined;
  const isTestRazorpay = (realEnv.RAZORPAY_KEY_ID ?? "").startsWith("rzp_test_");
  // ArtTag secrets (kms.ts, qr-signing.ts). Without the NTAG424 master key
  // every NFC scan fails its key lookup and shows "not found". Fresh demo-only
  // values, written to this file and nowhere else; a well-formed value from the
  // last run is kept so the tags and QR codes seeded then still verify.
  const tagSecrets = demoTagSecrets(previous);
  const env = {
    // Database + sign-in: the local Supabase only.
    DATABASE_URL: dbUrl,
    DATABASE_URL_UNPOOLED: dbUrl,
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    SERVER_SECRET: keep("SERVER_SECRET") ?? randomBytes(32).toString("base64"),
    CRON_SECRET: keep("CRON_SECRET") ?? randomBytes(24).toString("hex"),
    QR_SIGNING_ED25519_SEED: tagSecrets.QR_SIGNING_ED25519_SEED,
    NTAG424_MASTER_KEY_KMS_REF: tagSecrets.NTAG424_MASTER_KEY_KMS_REF,
    PHYSICAL_WALL_ENABLED: "true",
    MARKETPLACE_CHECKOUT_ENABLED: "true",
    // Chain: the local Anvil and its public dev accounts only.
    NEXT_PUBLIC_DEFAULT_CHAIN_ID: String(CHAIN_ID),
    LOCAL_CHAIN_RPC_URL: RPC_URL,
    NEXT_PUBLIC_NFT_CONTRACT_ADDRESS: deployed.ArtwallCOA,
    ARTWORK_REGISTRY_ADDRESS: deployed.ArtworkRegistry,
    REVENUE_DISTRIBUTOR_ADDRESS: deployed.RevenueDistributor,
    WALL_REGISTRY_ADDRESS: deployed.WallRegistry,
    EXHIBITION_MANAGER_ADDRESS: deployed.ExhibitionManager,
    MERKLE_VERIFIER_ADDRESS: deployed.MerkleVerifier,
    CHAIN_OPERATOR_PRIVATE_KEY: ANVIL_ACCOUNTS.operator.key,
    CHAIN_OPERATOR_KMS_KEY_ID: "",
    MINT_SIGNER_PRIVATE_KEY: ANVIL_ACCOUNTS.anchorAndMintSigner.key,
    MINT_REQUIRED_CONFIRMATIONS: "1",
    CHAIN_OUTBOX_ENABLED: "true",
    // Binding an NFC tag HMACs its UID with this before writing it on chain.
    CHAIN_NFC_HASH_KEY: keep("CHAIN_NFC_HASH_KEY") ?? randomBytes(32).toString("hex"),
    CHAIN_INDEX_START_BLOCK: keep("CHAIN_INDEX_START_BLOCK") ?? String(Math.max(0, startBlock - 50)),
    CHAIN_DEFAULT_ROYALTY_BPS: "1000",
    NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: realEnv.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "local-demo-injected-wallets-only",
    // Outside services: switched off so the demo never writes to them.
    PINATA_JWT: "",
    RESEND_API_KEY: "",
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
    RAZORPAY_KEY_ID: isTestRazorpay ? realEnv.RAZORPAY_KEY_ID : "",
    RAZORPAY_KEY_SECRET: isTestRazorpay ? (realEnv.RAZORPAY_KEY_SECRET ?? "") : "",
    RAZORPAY_WEBHOOK_SECRET: isTestRazorpay ? (realEnv.RAZORPAY_WEBHOOK_SECRET || "local-demo") : "",
    NEXT_PUBLIC_RAZORPAY_KEY_ID: isTestRazorpay ? realEnv.RAZORPAY_KEY_ID : "",
  };
  writeEnvFile(
    ENV_FILE,
    env,
    `${ENV_MARKER}. Overrides apps/web/.env in \`pnpm dev\` only.\n# Delete it (or run \`pnpm demo:reset\`) to go back to your normal setup.\n# Cloudinary is NOT overridden: artwork uploads in the demo go to the Cloudinary account in apps/web/.env.`
  );

  // ── 6. Seed ───────────────────────────────────────────────────────────────
  log("6/7", "seeding catalogs, demo accounts, artworks, walls and exhibitions");
  run("node", ["apps/web/scripts/seed-physical-wall.mjs"], { env: dbEnv });
  const seedEnv = {
    SEED_DATABASE_URL: dbUrl,
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    // The seed signs slot QR codes and ArtTags with the same keys the app
    // verifies them with (seed-tag-crypto.mjs).
    SERVER_SECRET: env.SERVER_SECRET,
    QR_SIGNING_ED25519_SEED: env.QR_SIGNING_ED25519_SEED,
    NTAG424_MASTER_KEY_KMS_REF: env.NTAG424_MASTER_KEY_KMS_REF,
    NEXT_PUBLIC_APP_URL: env.NEXT_PUBLIC_APP_URL,
  };
  run("node", ["apps/web/scripts/seed-demo.mjs"], { env: seedEnv });
  run("node", ["apps/web/scripts/seed-virtual-wall.mjs"], { env: seedEnv });
  run("node", ["apps/web/scripts/seed-demo-venue-team.mjs"], { env: seedEnv });

  // ── 7. Done ───────────────────────────────────────────────────────────────
  log("7/7", "ready");
  console.log(`
  App:            pnpm demo:start   then open http://localhost:3000 (pnpm demo:dev for hot reload, needs more memory)
  Sign-in:        every demo account and its password is in SEED-CREDENTIALS.md (repo root)
  Walkthrough:    docs/runbooks/LOCAL-DEMO.md
  Local chain:    ${RPC_URL} (chain id ${CHAIN_ID}); contracts in contracts/deployments/${CHAIN_ID}.json
  Wallet for minting: import the Anvil test key for ${ANVIL_ACCOUNTS.artistWallet.address}
                  (printed in LOCAL-DEMO.md; it only works on this local chain)
`);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
