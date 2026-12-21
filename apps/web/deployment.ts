/**
 * The deployment record a web build is made for, checked at build time: a
 * mainnet build needs a complete `config/mainnet.json` with the keeper's
 * published key, and stops with one line when it does not have one.
 * scripts/check-mainnet-build.mjs builds from a record outside the repository
 * whose status is "check-only"; config/mainnet.json never has that status.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export type BuildNetwork = "testnet" | "mainnet";

export class DeploymentRecordError extends Error {
  override readonly name = "DeploymentRecordError";
}

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (typeof v === "object" && v !== null ? (v as Fields) : {});

/** What every record must name; a mainnet one also the classic USTRY issuer. */
const NEEDED: Record<string, string[]> = {
  contracts: ["factory", "mldsaVerifier", "lmsVerifier", "swapGuard", "spendingLimit"],
  assets: ["usdc", "usdcIssuer", "ustry"],
  pool: ["address", "wasmHash", "usdcIdx", "ustryIdx"],
};

/** What the deploy script writes about the deploy itself (`transactions` may be empty after a resume). */
const DEPLOYED = ["deployer", "deployedAt", "transactions"];

/** Why `record` cannot be built for `network`; null when it can. */
export function recordProblem(
  network: BuildNetwork,
  record: unknown,
  status: "complete" | "check-only" = "complete",
): string | null {
  const file = fields(record);
  if (file["network"] !== network) return `is for ${String(file["network"])}, not ${network}`;
  if (network === "mainnet" && file["status"] !== status) {
    return `has status "${String(file["status"])}", not "${status}"; finish the deploy first`;
  }
  if (network === "mainnet" && status === "complete") {
    const missing = DEPLOYED.find((name) => !file[name]);
    if (missing !== undefined) return `has no ${missing}: the deploy script did not write it`;
  }
  for (const [group, names] of Object.entries(NEEDED)) {
    const have = fields(file[group]);
    const wanted = group === "assets" && network === "mainnet" ? [...names, "ustryIssuer"] : names;
    for (const name of wanted) {
      if (have[name] === undefined || have[name] === "") return `has no ${group}.${name}`;
    }
  }
  const { publicKey, keyHash } = fields(file["agent"]);
  if (typeof publicKey !== "string" || typeof keyHash !== "string") {
    return "has no agent key (deploy with --agent-public-key)";
  }
  if (createHash("sha256").update(Buffer.from(publicKey, "hex")).digest("hex") !== keyHash) {
    return "has an agent key that does not match its hash";
  }
  return null;
}

const factoryOf = (record: unknown): unknown => fields(fields(record)["contracts"])["factory"];

function readRecord(path: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new DeploymentRecordError(`${name} is not readable JSON`);
  }
}

/**
 * The record for `network`: `config/<network>.json`, or the file `override`
 * names: a rehearsal deployment on testnet, a "check-only" record on mainnet.
 */
export function loadDeployment(network: BuildNetwork, root: string, override?: string): unknown {
  const name = override ?? `config/${network}.json`;
  const path = override ?? `${root}/${name}`;
  if (!existsSync(path)) {
    throw new DeploymentRecordError(`no ${name}: Bondfire is not deployed on ${network}`);
  }
  const record = readRecord(path, name);
  const status = override === undefined ? "complete" : "check-only";
  const problem = recordProblem(network, record, status);
  if (problem !== null) throw new DeploymentRecordError(`${name} ${problem}`);
  if (network === "mainnet" && override === undefined) {
    const testnet = readRecord(`${root}/config/testnet.json`, "config/testnet.json");
    if (factoryOf(record) === factoryOf(testnet)) {
      throw new DeploymentRecordError(`${name} names the testnet factory`);
    }
  }
  return record;
}
