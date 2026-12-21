/**
 * Checks a deployment against the reproducible build:
 *
 *   npx tsx scripts/check-deployment.ts testnet
 *
 * For every contract in `config/<network>.json` it downloads the wasm the
 * network runs and compares its SHA-256 with `wasm/SHA256SUMS`, which CI
 * rebuilds from source. It also checks that the factory deploys the vault
 * wasm of the same build with the verifiers of this deployment, and that
 * the pool runs the wasm recorded in the config.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { isTransportError, unreachable } from "./cli.ts";

const network = process.argv[2];
if ((network !== "testnet" && network !== "mainnet") || process.argv.length > 3) {
  process.stderr.write("usage: npx tsx scripts/check-deployment.ts testnet|mainnet\n");
  process.exit(2);
}
const record = new URL(`../config/${network}.json`, import.meta.url);
if (!existsSync(record)) {
  process.stderr.write(`no deployment record config/${network}.json yet: nothing to check\n`);
  process.exit(2);
}

const sums = new Map(
  readFileSync(new URL("../wasm/SHA256SUMS", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [sum, file] = line.split(/\s+/);
      if (!sum || !file) throw new Error(`bad SHA256SUMS line: ${line}`);
      return [file.replace(/\.wasm$/, ""), sum] as const;
    }),
);
const config = JSON.parse(readFileSync(record, "utf8")) as {
  contracts: Record<string, string>;
  assets: { usdc: string; ustry: string };
  pool: { address: string; wasmHash: string; usdcIdx: number; ustryIdx: number };
};

const chain = new Chain(NETWORKS[network]);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const expected: [label: string, contract: string, sum: string | undefined][] = [
  ["factory", config.contracts.factory ?? "", sums.get("bondfire_factory")],
  [
    "ML-DSA-65 verifier",
    config.contracts.mldsaVerifier ?? "",
    sums.get("bondfire_verifier_ml_dsa_65"),
  ],
  ["LMS verifier", config.contracts.lmsVerifier ?? "", sums.get("bondfire_verifier_lms")],
  ["swap guard", config.contracts.swapGuard ?? "", sums.get("bondfire_swap_guard")],
  [
    "spending limit",
    config.contracts.spendingLimit ?? "",
    sums.get("multisig_spending_limit_policy_example"),
  ],
  ["pool", config.pool.address, config.pool.wasmHash],
];
if (network === "testnet") {
  expected.push(["pUSTRY", config.assets.ustry, sums.get("bondfire_practice_token")]);
}

try {
  // One read first: a network that cannot be reached prints one line.
  await chain.rpc.getLatestLedger();
} catch (error) {
  if (!isTransportError(error)) throw error;
  process.stderr.write(`${unreachable(chain.network.rpcUrl)}\n`);
  process.exit(1);
}

let failures = 0;
const report = (ok: boolean, line: string) => {
  if (!ok) failures++;
  process.stdout.write(`${ok ? "ok  " : "FAIL"}  ${line}\n`);
};

for (const [label, contract, sum] of expected) {
  if (!contract || !sum) {
    report(false, `${label}: missing from the config or SHA256SUMS`);
    continue;
  }
  const onChain = sha256(await chain.rpc.getContractWasmByContractId(contract));
  report(onChain === sum, `${label} ${contract}  ${onChain}`);
}

const vaultHash = Buffer.from(
  (await chain.read(config.contracts.factory ?? "", "vault_wasm_hash")) as Uint8Array,
).toString("hex");
report(vaultHash === sums.get("bondfire_vault"), `factory deploys vault wasm ${vaultHash}`);

const vaultConfig = (await chain.read(config.contracts.factory ?? "", "config")) as Record<
  string,
  unknown
>;
const configured: [field: string, want: unknown][] = [
  ["mldsa_verifier", config.contracts.mldsaVerifier],
  ["lms_verifier", config.contracts.lmsVerifier],
  ["spending_limit", config.contracts.spendingLimit],
  ["swap_guard", config.contracts.swapGuard],
  ["pool", config.pool.address],
  ["usdc", config.assets.usdc],
  ["ustry", config.assets.ustry],
  ["usdc_idx", config.pool.usdcIdx],
  ["ustry_idx", config.pool.ustryIdx],
];
for (const [field, want] of configured) {
  const value = vaultConfig[field];
  report(value === want, `factory config ${field} = ${String(value)}`);
}

if (failures > 0) {
  process.stderr.write(`${failures} check(s) failed\n`);
  process.exit(1);
}
process.stdout.write(`deployment on ${network} matches the reproducible build\n`);
