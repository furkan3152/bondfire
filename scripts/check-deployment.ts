/**
 * Checks a deployment against the reproducible build:
 *
 *   npm run check:testnet
 *   npm run check:mainnet
 *
 * For every contract in `config/<network>.json` it downloads the wasm the
 * network runs and compares its SHA-256 with `wasm/SHA256SUMS`, which CI
 * rebuilds from source. It also checks that the factory deploys the vault
 * wasm of the same build with the verifiers of this deployment, and that
 * the pool runs the wasm recorded in the config. Read-only, no key.
 */
import { existsSync, readFileSync } from "node:fs";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { isTransportError, unreachable } from "./cli.ts";
import { compareDeployment, readDeployment, type DeploymentRecord } from "./deployment.ts";
import { readWasmSums } from "./wasm-sums.ts";

const network = process.argv[2];
if ((network !== "testnet" && network !== "mainnet") || process.argv.length > 3) {
  process.stderr.write("usage: npx tsx scripts/check-deployment.ts testnet|mainnet\n");
  process.exit(2);
}
const file = new URL(`../config/${network}.json`, import.meta.url);
if (!existsSync(file)) {
  process.stderr.write(`no deployment record config/${network}.json yet: nothing to check\n`);
  process.exit(2);
}
const record = JSON.parse(readFileSync(file, "utf8")) as DeploymentRecord;
const chain = new Chain(NETWORKS[network]);

try {
  // One read first: a network that cannot be reached prints one line.
  await chain.rpc.getLatestLedger();
} catch (error) {
  if (!isTransportError(error)) throw error;
  process.stderr.write(`${unreachable(chain.network.rpcUrl)}\n`);
  process.exit(1);
}

const onChain = await readDeployment(chain, network, record);
const lines = compareDeployment(network, record, readWasmSums(), onChain);
for (const { ok, line } of lines) process.stdout.write(`${ok ? "ok  " : "FAIL"}  ${line}\n`);
const failures = lines.filter((l) => !l.ok).length;
if (failures > 0) {
  process.stderr.write(`${failures} check(s) failed\n`);
  process.exit(1);
}
process.stdout.write(`deployment on ${network} matches the reproducible build\n`);
