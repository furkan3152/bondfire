/**
 * The funding minimum `N` of `Add wood` (decision 27), computed per network:
 * 1 XLM base reserve + 0.5 XLM per entry trustline + `FEE_FLOAT` + the
 * measured camp deploy cost + the measured keeper-pass grant cost, rounded
 * up to a whole XLM.
 */
import { BASE_RESERVE, FEE_FLOAT } from "./reserve.ts";
import { UNIT, ceilDiv } from "./units.ts";

export type EntryNetwork = "testnet" | "mainnet";

/** Fees (inclusion, resources and rent) of the two owner transactions that N pays for, in stroops. */
export interface OwnerRent {
  deploy: bigint;
  grant: bigint;
  /** Where the figures come from. */
  source: string;
}

/**
 * Measured 16 Dec on testnet from the fee charged to the demo's owner
 * accounts (read from Horizon): `factory.deploy` 0.0834064 XLM and the
 * first `grant_keeper` 0.3762551 XLM (the largest of seven runs each).
 * Mainnet has not been measured yet; until it is, it uses twice the testnet
 * figures, and the record must be replaced by the mainnet measurement
 * before the mainnet build ships.
 */
export const OWNER_RENT: Record<EntryNetwork, OwnerRent> = {
  testnet: { deploy: 834_064n, grant: 3_762_551n, source: "measured on testnet, 16 Dec" },
  mainnet: {
    deploy: 2n * 834_064n,
    grant: 2n * 3_762_551n,
    source: "planning value (2x testnet) until measured on mainnet",
  },
};

/**
 * Classic trustlines the entry account needs: USDC on both networks, and
 * USTRY on mainnet (on testnet `pUSTRY` is a contract token and needs none).
 */
export function entryTrustlineCount(network: EntryNetwork): number {
  return network === "mainnet" ? 2 : 1;
}

/** The funding minimum N in base units, a whole number of XLM. */
export function fundingMinimum(network: EntryNetwork, rent = OWNER_RENT[network]): bigint {
  const reserve = 2n * BASE_RESERVE + BigInt(entryTrustlineCount(network)) * BASE_RESERVE;
  const total = reserve + FEE_FLOAT + rent.deploy + rent.grant;
  return ceilDiv(total, UNIT) * UNIT;
}

/** What `Add wood` shows before the camp exists: ready to deploy, or how much more to send. */
export type FundingProgress =
  { state: "waiting" } | { state: "short"; received: bigint; missing: bigint } | { state: "ready" };

export function fundingProgress(xlm: bigint, minimum: bigint): FundingProgress {
  if (xlm <= 0n) return { state: "waiting" };
  if (xlm < minimum) return { state: "short", received: xlm, missing: minimum - xlm };
  return { state: "ready" };
}
