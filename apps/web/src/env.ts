/** Build-time network and its deployment record (config/<network>.json, checked by ../deployment.ts). */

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
    /** Asset code of that issuer; USTRY when the record names none. */
    ustryCode?: string;
    ustryLabel?: string;
  };
  pool: { address: string; usdcIdx: number; ustryIdx: number; wasmHash: string };
  agent: { publicKey: string; keyHash: string };
  wasm: Record<string, string>;
  maxWeeklyLimit: string;
  exchange?: { address: string; label: string };
}

declare const __DEPLOYMENT__: Deployment;
export const DEPLOYMENT = __DEPLOYMENT__;

/**
 * The practice camp: testnet with the project's own stand-in bond, friendbot
 * and the practice service's routes. A testnet record whose bond is a
 * classic asset (`ustryIssuer`, a rehearsal) shows the mainnet screens.
 */
export const PRACTICE = IS_TESTNET && DEPLOYMENT.assets.ustryIssuer === undefined;

declare const __SITES__: { mainnet: string; practice: string };
/** The other hosted site: play money from the real-money one, and the other way round. */
export const OTHER_SITE = IS_TESTNET ? __SITES__.mainnet : __SITES__.practice;
/** The feedback form, on the practice site only: the real-money origin holds owner keys. */
export const FEEDBACK = IS_TESTNET
  ? "/feedback.html"
  : `${__SITES__.practice}/feedback.html?from=mainnet`;

/** The badge on every screen. */
export const NETWORK_LABEL = PRACTICE
  ? "TEST · play money"
  : IS_TESTNET
    ? "TEST · rehearsal"
    : "MAIN · real money";

/** What the keeper buys, by the deployment's label: on testnet the practice stand-in (pUSTRY). */
export const BOND = DEPLOYMENT.assets.ustryLabel ?? "USTRY";
/** The same name without the label's note, for running text: "pUSTRY", not "pUSTRY (testnet stand-in)". */
export const BOND_NAME = BOND.split(" (")[0] ?? BOND;

/** The source repository; the Proof board links the wasm sums and the deployed commit to it. */
export const REPOSITORY = "https://github.com/furkan3152/bondfire";

export const EXPLORER = `https://stellar.expert/explorer/${IS_TESTNET ? "testnet" : "public"}`;
