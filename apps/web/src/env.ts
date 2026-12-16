/** Build-time network and its deployment record (config/<network>.json). */
import testnet from "../../../config/testnet.json";

declare const __NETWORK__: "testnet" | "mainnet";
export const NETWORK = __NETWORK__;
export const IS_TESTNET = NETWORK === "testnet";

export interface Deployment {
  network: string;
  contracts: {
    factory: string;
    mldsaVerifier: string;
    lmsVerifier: string;
    swapGuard: string;
    spendingLimit: string;
  };
  assets: {
    usdc: string;
    usdcIssuer: string;
    ustry: string;
    /** Issuer of classic USTRY (mainnet), whose trustline the entry wallet adds. */
    ustryIssuer?: string;
    ustryLabel?: string;
  };
  pool: { address: string; usdcIdx: number; ustryIdx: number; wasmHash: string };
  agent: { publicKey: string; keyHash: string };
  wasm: Record<string, string>;
  maxWeeklyLimit: string;
  exchange?: { address: string; label: string };
}

// The mainnet record joins this map with the mainnet deployment.
const DEPLOYMENTS: Partial<Record<"testnet" | "mainnet", Deployment>> = {
  testnet: testnet,
};
const found = DEPLOYMENTS[NETWORK];
if (!found) throw new Error(`no deployment record for ${NETWORK}`);
export const DEPLOYMENT: Deployment = found;

export const EXPLORER = `https://stellar.expert/explorer/${IS_TESTNET ? "testnet" : "public"}`;
