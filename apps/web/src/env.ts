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

/** What the keeper buys, by the deployment's label: on testnet the practice stand-in (pUSTRY). */
export const BOND = DEPLOYMENT.assets.ustryLabel ?? "USTRY";
/** The same name without the label's note, for running text: "pUSTRY", not "pUSTRY (testnet stand-in)". */
export const BOND_NAME = BOND.split(" (")[0] ?? BOND;

/** The source repository; the Proof board links the wasm sums and the deployed commit to it. */
export const REPOSITORY = "https://github.com/furkan3152/bondfire";

export const EXPLORER = `https://stellar.expert/explorer/${IS_TESTNET ? "testnet" : "public"}`;
