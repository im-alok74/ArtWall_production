// Start the demo app and its background jobs.
//
// The deployed app runs these jobs from a scheduler (apps/api); locally this
// script calls the same cron endpoints so chain writes, the indexer and the
// daily Merkle anchor actually happen while you click through the demo.
//
//   pnpm demo:dev     next dev (Turbopack). Hot reload, but it compiles every
//                     page on first visit and can take several GB.
//   pnpm demo:start   low-memory mode: one production build (webpack, Node
//                     heap capped), then `next start`, which stays around
//                     200-300 MB. Rebuilds only when the code or the demo
//                     settings changed. `--rebuild` forces a build.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ENV_FILE, ROOT, STATE_DIR, fail, has, log, readEnvFile, run } from "./lib.mjs";
import { ensureChain } from "./chain.mjs";
import { NTAG424_KEY_PATTERN, QR_SEED_PATTERN } from "../../apps/web/scripts/seed-tag-crypto.mjs";

const PROD = process.argv.includes("--prod");
const FORCE_BUILD = process.argv.includes("--rebuild");
const WEB = join(ROOT, "apps", "web");
// Heap caps for Node. Turbopack's compiler is native and ignores these, which
// is why the low-memory build uses webpack.
const BUILD_HEAP_MB = process.env.DEMO_BUILD_HEAP_MB ?? "1536";
const SERVE_HEAP_MB = process.env.DEMO_SERVE_HEAP_MB ?? "1024";

const env = readEnvFile(ENV_FILE);
if (!env.CRON_SECRET) fail("apps/web/.env.development.local is missing. Run `pnpm demo:up` first.");
// A demo env from before these keys were written would start fine and then
// show "not found" for every NFC scan, so stop here instead.
if (!NTAG424_KEY_PATTERN.test(env.NTAG424_MASTER_KEY_KMS_REF ?? "") || !QR_SEED_PATTERN.test(env.QR_SIGNING_ED25519_SEED ?? "")) {
  fail("the demo env has no valid NTAG424_MASTER_KEY_KMS_REF or QR_SIGNING_ED25519_SEED. Run `pnpm demo:up` again to write them.");
}

const shell = process.platform === "win32";

// `next build` and `next start` run with NODE_ENV=production, so Next never
// reads .env.development.local. Hand the demo settings over as process
// environment instead; process env also wins over anything in apps/web/.env.
const prodEnv = { ...process.env, ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" };

if (!has("docker", ["info"])) fail("Docker is not running. Start Docker Desktop first.");
const status = run("pnpm", ["exec", "supabase", "status"], { capture: true, allowFail: true });
if (status.status !== 0) {
  log("dev", "local Supabase is not running, starting it (run `pnpm demo:up` if this is a fresh machine)");
  run("node", ["scripts/demo/supabase-start.mjs"]);
}
// After Supabase, because the build needs the database (the sitemap queries it);
// before the chain, to leave the build as much memory as possible.
if (PROD) buildIfNeeded();
await ensureChain();

const app = PROD
  ? spawn("pnpm", ["--filter", "@artwall/web", "exec", "next", "start", "-p", "3000"], {
      cwd: ROOT,
      stdio: "inherit",
      shell,
      env: { ...prodEnv, NODE_OPTIONS: `--max-old-space-size=${SERVE_HEAP_MB}` },
    })
  : spawn("pnpm", ["--filter", "@artwall/web", "dev"], { cwd: ROOT, stdio: "inherit", shell });

function buildIfNeeded() {
  // Fingerprint of what the build depends on: the commit, uncommitted edits,
  // and the demo settings (NEXT_PUBLIC_* values are baked in at build time).
  const head = run("git", ["rev-parse", "HEAD"], { capture: true, allowFail: true }).stdout ?? "";
  const dirty = run("git", ["status", "--porcelain", "--", "apps/web", "packages"], { capture: true, allowFail: true }).stdout ?? "";
  const fingerprint = createHash("sha256").update(head).update(dirty).update(readFileSync(ENV_FILE)).digest("hex");
  const stamp = join(STATE_DIR, "build-fingerprint");
  const built = existsSync(join(WEB, ".next", "BUILD_ID")) && existsSync(stamp) && readFileSync(stamp, "utf8") === fingerprint;
  if (built && !FORCE_BUILD) {
    log("start", "build is up to date (pass --rebuild to build again)");
    return;
  }
  log("start", `building the app once (webpack, Node heap ${BUILD_HEAP_MB} MB, a few minutes). Close the browser and other apps if memory is tight.`);
  const build = run("pnpm", ["--filter", "@artwall/web", "exec", "next", "build", "--webpack"], {
    allowFail: true,
    env: { ...prodEnv, NODE_OPTIONS: `--max-old-space-size=${BUILD_HEAP_MB}`, NEXT_BUILD_CPUS: "1" },
  });
  if (build.status !== 0) {
    fail(
      "The build failed. If it ran out of memory: `pnpm demo:down` (frees Docker's memory), close other apps, then `pnpm demo:start --rebuild`. " +
        "`DEMO_BUILD_HEAP_MB=2048` gives Node more room if the machine has it."
    );
  }
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(stamp, fingerprint);
}

app.on("exit", (code) => process.exit(code ?? 0));

const BASE = "http://localhost:3000";
const JOBS = [
  { path: "/api/cron/chain-outbox", everyMs: 15_000 },
  { path: "/api/cron/chain-indexer", everyMs: 20_000 },
  { path: "/api/cron/merkle-root", everyMs: 5 * 60_000 },
  { path: "/api/cron/demand-aggregate", everyMs: 60_000 },
  { path: "/api/cron/deliver-notifications", everyMs: 60_000 },
];
const lastRun = new Map();

async function tick() {
  for (const job of JOBS) {
    if (Date.now() - (lastRun.get(job.path) ?? 0) < job.everyMs) continue;
    lastRun.set(job.path, Date.now());
    try {
      const res = await fetch(BASE + job.path, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
      const body = (await res.text()).slice(0, 200).replace(/\s+/g, " ");
      if (!res.ok || /"(submitted|confirmed|indexed|failed|dead)":\s*[1-9]/.test(body)) {
        console.log(`[demo jobs] ${job.path} -> ${res.status} ${body}`);
      }
    } catch {
      // The app is still starting; try again next tick.
    }
  }
}
log("dev", "app starting on http://localhost:3000; background jobs run every 15-60 s");
setTimeout(() => setInterval(tick, 5_000), 20_000);

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
