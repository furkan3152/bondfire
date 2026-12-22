/**
 * A deployment compared with the reproducible build, for
 * `scripts/check-deployment.ts` and `scripts/proof.ts`: the wasm of every
 * shared contract, and what the factory deploys and configures.
 */
import { createHash } from "node:crypto";

import type { Chain } from "../packages/core/src/chain.ts";

export interface DeploymentRecord {
  contracts: Record<string, string>;
  assets: { usdc: string; ustry: string };
  pool: { address: string; wasmHash: string; usdcIdx: number; ustryIdx: number };
}

/** What the network answers about a deployment. */
export interface OnChain {
  /** Hex SHA-256 of the wasm each contract runs, by contract ID. */
  wasm: Map<string, string>;
  /** The vault wasm the factory deploys, hex. */
  vaultHash: string;
  factoryConfig: Record<string, unknown>;
}

export interface Comparison {
  /** A Bondfire contract's code, the pool's code, or what the factory deploys. */
  about: "wasm" | "pool" | "factory";
  ok: boolean;
  line: string;
}

/** Each shared contract with the wasm hash it must run (undefined: unknown to the build). */
function expectedWasm(
  network: "testnet" | "mainnet",
  record: DeploymentRecord,
  sums: Record<string, string>,
): [label: string, contract: string, sum: string | undefined][] {
  const c = record.contracts;
  return [
    ["factory", c["factory"] ?? "", sums["bondfire_factory"]],
    ["ML-DSA-65 verifier", c["mldsaVerifier"] ?? "", sums["bondfire_verifier_ml_dsa_65"]],
    ["LMS verifier", c["lmsVerifier"] ?? "", sums["bondfire_verifier_lms"]],
    ["swap guard", c["swapGuard"] ?? "", sums["bondfire_swap_guard"]],
    ["spending limit", c["spendingLimit"] ?? "", sums["multisig_spending_limit_policy_example"]],
    ["pool", record.pool.address, record.pool.wasmHash],
    ...(network === "testnet"
      ? [
          ["pUSTRY", record.assets.ustry, sums["bondfire_practice_token"]] satisfies [
            string,
            string,
            string | undefined,
          ],
        ]
      : []),
  ];
}

/** Reads what {@link compareDeployment} needs. Read-only, no key. */
export async function readDeployment(
  chain: Chain,
  network: "testnet" | "mainnet",
  record: DeploymentRecord,
): Promise<OnChain> {
  const factory = record.contracts["factory"] ?? "";
  const ids = expectedWasm(network, record, {}).flatMap(([, id]) => (id === "" ? [] : [id]));
  const [hashes, vault, factoryConfig] = await Promise.all([
    Promise.all(
      ids.map(async (id): Promise<[string, string]> => {
        const wasm = await chain.rpc.getContractWasmByContractId(id);
        return [id, createHash("sha256").update(wasm).digest("hex")];
      }),
    ),
    chain.read(factory, "vault_wasm_hash"),
    chain.read(factory, "config"),
  ]);
  return {
    wasm: new Map(hashes),
    vaultHash: Buffer.from(vault as Uint8Array).toString("hex"),
    factoryConfig: factoryConfig as Record<string, unknown>,
  };
}

/** One line per compared value; `sums` maps a wasm name to its hex SHA-256 in the repository. */
export function compareDeployment(
  network: "testnet" | "mainnet",
  record: DeploymentRecord,
  sums: Record<string, string>,
  onChain: OnChain,
): Comparison[] {
  const lines: Comparison[] = expectedWasm(network, record, sums).map(([label, contract, sum]) => {
    const about = label === "pool" ? "pool" : "wasm";
    if (contract === "" || sum === undefined) {
      return { about, ok: false, line: `${label}: missing from the config or SHA256SUMS` };
    }
    const runs = onChain.wasm.get(contract);
    return { about, ok: runs === sum, line: `${label} ${contract}  ${runs ?? "no wasm"}` };
  });
  lines.push({
    about: "factory",
    ok: onChain.vaultHash === sums["bondfire_vault"],
    line: `factory deploys vault wasm ${onChain.vaultHash}`,
  });
  const c = record.contracts;
  const configured: [field: string, want: unknown][] = [
    ["mldsa_verifier", c["mldsaVerifier"]],
    ["lms_verifier", c["lmsVerifier"]],
    ["spending_limit", c["spendingLimit"]],
    ["swap_guard", c["swapGuard"]],
    ["pool", record.pool.address],
    ["usdc", record.assets.usdc],
    ["ustry", record.assets.ustry],
    ["usdc_idx", record.pool.usdcIdx],
    ["ustry_idx", record.pool.ustryIdx],
  ];
  for (const [field, want] of configured) {
    const value = onChain.factoryConfig[field];
    lines.push({
      about: "factory",
      ok: want !== undefined && value === want,
      line: `factory config ${field} = ${String(value)}`,
    });
  }
  return lines;
}
