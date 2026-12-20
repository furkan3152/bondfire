/**
 * Amounts, timing and view types without the Stellar SDK (loaded before it).
 * The entry-wallet rules live in `@bondfire/core/entry`, which has no SDK import.
 */
import { fundingMinimum } from "@bondfire/core/entry";

import { NETWORK } from "../env.ts";

export { UNIT, toDecimal, toUnits } from "@bondfire/core/entry";
/**
 * The funding minimum `N` shown on `Add wood` (decision 27), computed from
 * the network's trustlines, the fee float and the measured deploy and grant
 * costs.
 */
export const FUNDING_MIN = fundingMinimum(NETWORK);

export interface KeeperPass {
  weeklyLimit: bigint;
  maxPrice: bigint;
  validUntil: number;
  agentKeyHash: string;
}

export interface CampView {
  ledger: number;
  entry: { exists: boolean; xlm: bigint; usdc: bigint | null; ustry: bigint | null };
  camp: string;
  campExists: boolean;
  fuel: bigint;
  bonds: bigint;
  keeper: KeeperPass | null;
  remaining: bigint | null;
  /** When the spending window has room for a 1 USDC buy again (Unix ms), if it has none now. */
  reopensAt: number | null;
  nextLeaf: number;
  buys: number;
  nav: { nav7: bigint; timestamp: number } | null;
  /** Spot price of the pool, USDC per USTRY with 7 decimals. */
  poolPrice: bigint | null;
  /** Conversion and sweep are held for a take-out (decision 27). */
  held: boolean;
  readAt: number;
}
