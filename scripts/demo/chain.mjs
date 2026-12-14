// The local Anvil chain and the six-contract deploy, for the laptop demo.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ANVIL_ACCOUNTS,
  ANVIL_CONTAINER,
  CHAIN_ID,
  FOUNDRY_IMAGE,
  ROOT,
  RPC_PORT,
  RPC_URL,
  STATE_DIR,
  chainIsUp,
  rpc,
  run,
  startDetached,
  usingDockerFoundry,
  waitFor,
} from "./lib.mjs";

const DEPLOYMENTS = join(ROOT, "contracts", "deployments", `${CHAIN_ID}.json`);
// Two-second blocks so a write reaches the app's 3-block confirmation depth
// in about six seconds; the state file keeps the chain across restarts so it
// stays in step with the database.
const ANVIL_ARGS = ["--chain-id", String(CHAIN_ID), "--block-time", "2"];

export async function ensureChain() {
  if (await chainIsUp()) return;
  if (usingDockerFoundry()) {
    run("docker", ["rm", "-f", ANVIL_CONTAINER], { allowFail: true, capture: true });
    run("docker", [
      "run", "-d", "--name", ANVIL_CONTAINER,
      "-p", `127.0.0.1:${RPC_PORT}:8545`,
      "-v", `${STATE_DIR}:/state`,
      "--entrypoint", "anvil",
      FOUNDRY_IMAGE,
      "--host", "0.0.0.0", ...ANVIL_ARGS, "--state", "/state/anvil-state.json",
    ]);
  } else {
    startDetached(
      "anvil",
      ["--port", String(RPC_PORT), ...ANVIL_ARGS, "--state", join(STATE_DIR, "anvil-state.json")],
      join(STATE_DIR, "anvil.log")
    );
  }
  await waitFor(chainIsUp, "the local chain", 90_000);
}

export async function stopChain() {
  if (usingDockerFoundry()) {
    // `docker stop` lets anvil write its state file before it exits.
    run("docker", ["stop", ANVIL_CONTAINER], { allowFail: true, capture: true });
    run("docker", ["rm", "-f", ANVIL_CONTAINER], { allowFail: true, capture: true });
    return;
  }
  if (process.platform === "win32") run("taskkill", ["/IM", "anvil.exe"], { allowFail: true, capture: true });
  else run("pkill", ["-INT", "-x", "anvil"], { allowFail: true, capture: true });
}

async function hasCode(address) {
  try {
    const code = await rpc("eth_getCode", [address, "latest"]);
    return typeof code === "string" && code.length > 2;
  } catch {
    return false;
  }
}

export async function deployContracts() {
  if (existsSync(DEPLOYMENTS)) {
    const deployed = JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
    if (deployed.ArtwallCOA && (await hasCode(deployed.ArtwallCOA)) && (await hasCode(deployed.ArtworkRegistry))) {
      return deployed;
    }
  }
  const env = {
    DEPLOYER_PRIVATE_KEY: ANVIL_ACCOUNTS.deployer.key,
    FINAL_ADMIN_ADDRESS: ANVIL_ACCOUNTS.finalAdmin.address,
    OPERATOR_ADDRESS: ANVIL_ACCOUNTS.operator.address,
    ANCHOR_ADDRESS: ANVIL_ACCOUNTS.anchorAndMintSigner.address,
    MINT_SIGNER_ADDRESS: ANVIL_ACCOUNTS.anchorAndMintSigner.address,
  };
  if (usingDockerFoundry()) {
    const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    run("docker", [
      "run", "--rm",
      "-v", `${join(ROOT, "contracts")}:/work`, "-w", "/work",
      "--add-host", "host.docker.internal:host-gateway",
      ...envArgs,
      "--entrypoint", "forge",
      FOUNDRY_IMAGE,
      "script", "script/DeployAll.s.sol", "--rpc-url", `http://host.docker.internal:${RPC_PORT}`, "--broadcast",
    ]);
  } else {
    run("forge", ["script", "script/DeployAll.s.sol", "--rpc-url", RPC_URL, "--broadcast"], {
      cwd: join(ROOT, "contracts"),
      env,
    });
  }
  if (!existsSync(DEPLOYMENTS)) throw new Error(`the deploy did not write ${DEPLOYMENTS}`);
  return JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
}
