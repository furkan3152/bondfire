/**
 * Amounts, timing and view types without the Stellar SDK (loaded before it).
 * The entry-wallet rules live in `@bondfire/core/entry`, which has no SDK import.
 */
import {
  BASE_RESERVE,
  CAMP_CAP,
  FEE_FLOAT,
  TESTNET_CONVERT_MAX,
  UNIT,
  entryTrustlineCount,
  fundingMinimum,
  type BuyHistory,
  type PassState,
  type Plan,
  type PlanBuy,
} from "@bondfire/core/entry";

import { NETWORK } from "../env.ts";

export { UNIT, toDecimal, toUnits } from "@bondfire/core/entry";

/** Whole units (XLM or dollars) of a whole-unit amount, e.g. 6 or 100. */
export const whole = (units: bigint): string => String(units / UNIT);

/**
 * The funding minimum `N` shown on `Add wood` (decision 27), computed from
 * the network's trustlines, the fee float and the measured deploy and grant
 * costs.
 */
export const FUNDING_MIN = fundingMinimum(NETWORK);

/**
 * What stays in the entry wallet out of N: Stellar's minimum balance (two
 * base reserves and one per trustline) plus the fee float. The rest of N
 * pays the camp deploy and the first pass.
 */
export const ENTRY_KEEPS = (2n + BigInt(entryTrustlineCount(NETWORK))) * BASE_RESERVE + FEE_FLOAT;

/** The most USDC the app carries into a camp (packages/core `CAMP_CAP`). */
export const CAMP_LIMIT = CAMP_CAP[NETWORK];

/**
 * What the app really carries into a camp from the XLM sent. Mainnet: up to
 * the camp limit, after each deposit. Testnet: one conversion of at most
 * `TESTNET_CONVERT_MAX`, never again once the camp holds anything.
 */
export const CARRY_MAX =
  NETWORK === "testnet" && TESTNET_CONVERT_MAX < CAMP_LIMIT ? TESTNET_CONVERT_MAX : CAMP_LIMIT;

export interface KeeperPass extends Plan {
  maxPrice: bigint;
  validUntil: number;
  agentKeyHash: string;
  /** The swap guard refuses a keeper buy before this ledger; null when it has no rule. */
  notBefore: number | null;
  state: PassState;
}

export interface CampView {
  ledger: number;
  /** The network's time (Unix ms) when `ledger` was read; ledgers turn into dates from it. */
  ledgerAt: number;
  /** Seconds per ledger, measured over the last day (5 when it cannot be read). */
  pace: number;
  /**
   * The entry wallet. `read` is false when Horizon could not be read: the
   * amounts are then unknown (shown as such), never zero, and nothing
   * automatic runs.
   */
  entry: {
    exists: boolean;
    read: boolean;
    xlm: bigint;
    usdc: bigint | null;
    ustry: bigint | null;
  };
  camp: string;
  campExists: boolean;
  fuel: bigint;
  bonds: bigint;
  keeper: KeeperPass | null;
  /** The buys the spending limit has recorded for this pass. */
  planBuys: PlanBuy[];
  /**
   * What decides when a new pass may first buy; null when it could not be
   * read, and then no pass is signed.
   */
  history: BuyHistory | null;
  nextLeaf: number;
  buys: number;
  /** The ledger of the keeper's last buy (0 when none). */
  lastBuyLedger: number;
  nav: { nav7: bigint; timestamp: number } | null;
  /** Spot price of the pool, USDC per USTRY with 7 decimals. */
  poolPrice: bigint | null;
  /** Conversion and sweep are held for a take-out (decision 27). */
  held: boolean;
  readAt: number;
}
