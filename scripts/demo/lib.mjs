// Shared helpers for the laptop demo scripts (docs/runbooks/LOCAL-DEMO.md).
// Plain Node 22, no dependencies, Windows/macOS/Linux.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const STATE_DIR = join(ROOT, ".demo");
export const ENV_FILE = join(ROOT, "apps", "web", ".env.development.local");
export const ENV_MARKER = "# ArtWall laptop demo - written by `pnpm demo:up`";
export const CHAIN_ID = 31337;
export const RPC_PORT = 8545;
export const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
export const FOUNDRY_IMAGE = "ghcr.io/foundry-rs/foundry:stable";
export const ANVIL_CONTAINER = "artwall-demo-anvil";

/**
 * Supabase services the app does not use. ArtWall uses Supabase for sign-in
 * only, so the demo runs just Postgres, Auth (gotrue) and the API gateway
 * (kong): that keeps it inside a 4 GB Docker VM.
 */
export const SUPABASE_EXCLUDE = [
  "realtime",
  "storage-api",
  "imgproxy",
  "mailpit",
  "postgrest",
  "postgres-meta",
  "studio",
  "edge-runtime",
  "logflare",
  "vector",
  "supavisor",
];

/**
 * Anvil's built-in development accounts (the same on every machine, public,
 * worthless anywhere but a local chain). Roles follow the testnet runbook:
 * five distinct addresses, never reused.
 */
export const ANVIL_ACCOUNTS = {
  deployer: {
    address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    key: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  },
  finalAdmin: {
    address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    key: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  },
  operator: {
    address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    key: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  },
  anchorAndMintSigner: {
    address: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    key: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  },
  artistWallet: {
    address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    key: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  },
  buyerWallet: {
    address: "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
    key: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  },
};

export function log(step, message) {
  console.log(`\n[demo] ${step}: ${message}`);
}

export function fail(message) {
  console.error(`\n[demo] STOPPED: ${message}`);
  process.exit(1);
}

// Only pnpm is a .cmd file that Windows has to run through a shell. A shell also
// joins the arguments unquoted, so a path with a space ("All projects") breaks.
const needsShell = (cmd) => process.platform === "win32" && cmd === "pnpm";

/** Run a command, inherit output, throw on failure. */
export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    shell: needsShell(cmd),
    encoding: "utf8",
  });
  if (res.status !== 0 && !opts.allowFail) {
    const detail = opts.capture ? `\n${res.stdout ?? ""}${res.stderr ?? ""}` : "";
    throw new Error(`${cmd} ${args.join(" ")} exited with ${res.status}${detail}`);
  }
  return res;
}

export function has(cmd, args = ["--version"]) {
  const res = spawnSync(cmd, args, { stdio: "ignore", shell: needsShell(cmd) });
  return res.status === 0;
}

export function startDetached(cmd, args, logFile, opts = {}) {
  mkdirSync(STATE_DIR, { recursive: true });
  const out = logFile ? openLog(logFile) : "ignore";
  const child = spawn(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    detached: true,
    stdio: ["ignore", out, out],
    shell: needsShell(cmd),
    windowsHide: true,
  });
  child.unref();
  return child;
}

function openLog(file) {
  // A file descriptor the detached child keeps after this script exits.
  return openSync(file, "a");
}

export async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result;
}

export async function chainIsUp() {
  try {
    return Number(await rpc("eth_chainId")) === CHAIN_ID;
  } catch {
    return false;
  }
}

export async function waitFor(check, what, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Parse KEY=value lines (quotes optional). */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

export function readEnvFile(file) {
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
}

export function writeEnvFile(file, values, header) {
  const lines = [header, ""];
  for (const [k, v] of Object.entries(values)) lines.push(`${k}="${String(v).replace(/"/g, '\\"')}"`);
  writeFileSync(file, lines.join("\n") + "\n");
}

export function usingDockerFoundry() {
  return !(has("anvil") && has("forge"));
}
