// Stop the demo (data kept). `--reset` also wipes the demo database and chain.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { CHAIN_ID, ENV_FILE, ENV_MARKER, ROOT, STATE_DIR, log, run } from "./lib.mjs";
import { stopChain } from "./chain.mjs";

const reset = process.argv.includes("--reset");
log("down", "stopping the local chain");
await stopChain();
log("down", reset ? "stopping local Supabase and deleting its data" : "stopping local Supabase (data kept)");
run("pnpm", ["exec", "supabase", "stop", ...(reset ? ["--no-backup"] : [])], { allowFail: true });

if (reset) {
  rmSync(STATE_DIR, { recursive: true, force: true });
  rmSync(join(ROOT, "contracts", "deployments", `${CHAIN_ID}.json`), { force: true });
  rmSync(join(ROOT, "contracts", "broadcast", "DeployAll.s.sol", String(CHAIN_ID)), { recursive: true, force: true });
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").startsWith(ENV_MARKER)) rmSync(ENV_FILE);
  log("down", "demo data, chain state and apps/web/.env.development.local removed");
}
