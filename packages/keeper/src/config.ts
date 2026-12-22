/**
 * Network settings for the keeper, read from `config/<network>.json`
 * (the deployment record written by `scripts/deploy.ts`).
 */
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  Chain,
  NETWORKS,
  fromHex,
  mlDsaFromSeed,
  readMainnetNav,
  toHex,
  type CampConfig,
  type MlDsaKeyPair,
} from "@bondfire/core";

import { DEFAULT_MODEL } from "./constants.ts";
import type { NavView } from "./decider.ts";
import type { NetworkConfig } from "./reader.ts";

export type KeeperNetwork = "testnet" | "mainnet";

interface DeploymentFile {
  network: string;
  deployer?: string;
  keeper?: { model?: string };
  contracts: Record<string, string | undefined>;
  assets: { usdc: string; ustry: string };
  pool: { address: string; wasmHash: string; usdcIdx: number; ustryIdx: number };
  agent?: { publicKey: string; keyHash: string };
}

export type KeeperConfig = NetworkConfig & {
  mldsaVerifier: string;
  lmsVerifier: string;
  agentPublicKey: Uint8Array;
  /** The deployer's G address: an existing account, used as a simulation source. */
  deployer: string | null;
  /** The decider's model ID. */
  model: string;
};

/** `KEEPER_MODEL`, else `keeper.model` in the deployment file, else {@link DEFAULT_MODEL}. */
export function modelFor(fromFile: string | undefined, fromEnv: string | undefined): string {
  const model = fromEnv?.trim() || fromFile || DEFAULT_MODEL;
  if (!/^claude-[a-z0-9-]+$/.test(model)) throw new Error(`not a model id: ${model}`);
  return model;
}

export function loadConfig(
  network: KeeperNetwork,
  root = new URL("../../../", import.meta.url),
  env: Record<string, string | undefined> = process.env,
): KeeperConfig {
  const file = JSON.parse(
    readFileSync(new URL(`config/${network}.json`, root), "utf8"),
  ) as DeploymentFile;
  if (file.network !== network) throw new Error(`config/${network}.json is for ${file.network}`);
  const need = (v: string | undefined, name: string): string => {
    if (!v) throw new Error(`config/${network}.json has no ${name}`);
    return v;
  };
  const agent = file.agent;
  if (!agent) throw new Error(`config/${network}.json has no published agent key`);
  const agentPublicKey = fromHex(agent.publicKey);
  if (toHex(sha256(agentPublicKey)) !== agent.keyHash) {
    throw new Error("the published agent key does not match its hash");
  }
  return {
    network,
    factory: need(file.contracts.factory, "factory"),
    mldsaVerifier: need(file.contracts.mldsaVerifier, "mldsaVerifier"),
    lmsVerifier: need(file.contracts.lmsVerifier, "lmsVerifier"),
    spendingLimit: need(file.contracts.spendingLimit, "spendingLimit"),
    swapGuard: need(file.contracts.swapGuard, "swapGuard"),
    pool: file.pool.address,
    poolWasmHashes: [file.pool.wasmHash],
    usdc: file.assets.usdc,
    ustry: file.assets.ustry,
    usdcIdx: file.pool.usdcIdx,
    ustryIdx: file.pool.ustryIdx,
    agentKeyHash: agent.keyHash,
    agentPublicKey,
    deployer: file.deployer ?? null,
    model: modelFor(file.keeper?.model, env["KEEPER_MODEL"]),
  };
}

/** The contracts and pool a camp call names, from the deployment record. */
export function campConfigOf(
  cfg: NetworkConfig & { mldsaVerifier: string; lmsVerifier: string },
): CampConfig {
  return {
    factory: cfg.factory,
    mldsaVerifier: cfg.mldsaVerifier,
    lmsVerifier: cfg.lmsVerifier,
    pool: cfg.pool,
    usdc: cfg.usdc,
    ustry: cfg.ustry,
    usdcIdx: cfg.usdcIdx,
    ustryIdx: cfg.ustryIdx,
  };
}

/** The agent key from `AGENT_SECRET` (hex seed); refuses a key that is not the published one. */
export function agentFromSecret(secretHex: string, cfg: KeeperConfig): MlDsaKeyPair {
  if (!/^[0-9a-f]{64}$/i.test(secretHex.trim()))
    throw new Error("AGENT_SECRET must be a 32-byte hex seed");
  const agent = mlDsaFromSeed(fromHex(secretHex.trim()));
  if (toHex(agent.publicKey) !== toHex(cfg.agentPublicKey)) {
    throw new Error("AGENT_SECRET is not the published agent key of this network");
  }
  return agent;
}

/**
 * The reference price (SPEC 3.7, `get_nav`). Mainnet: the RedStone NAV and
 * its age. Testnet: no USTRY feed exists, so the reference is the practice
 * pool's rebalancer target, which is the mainnet NAV, and `nav` is null.
 */
export function referenceFor(network: KeeperNetwork, chain: Chain): () => Promise<NavView> {
  return async () => {
    const mainnet = network === "mainnet" ? chain : new Chain(NETWORKS.mainnet);
    const nav = await readMainnetNav(mainnet);
    const now = Math.floor(Date.now() / 1000);
    return network === "mainnet"
      ? {
          nav: Number(nav.nav7),
          // Negative when the feed is ahead of this clock, which counts as unavailable (`navLimit`).
          age_seconds: now - nav.timestamp,
          reference_price: Number(nav.nav7),
          reference_source: "redstone_nav",
        }
      : {
          nav: null,
          age_seconds: null,
          reference_price: Number(nav.nav7),
          reference_source: "testnet_rebalancer_target",
        };
  };
}
