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
/** Seconds between keeper runs (every 15 minutes). */
export const KEEPER_PERIOD = 15 * 60;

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
  nextLeaf: number;
  buys: number;
  /** USDC the keeper has spent on buys for this camp (swap guard stats). */
  usdcIn: bigint;
  /** The ledger of the keeper's last buy; 0 when none. */
  lastBuyLedger: number;
  nav: { nav7: bigint; timestamp: number } | null;
  /** Spot price of the pool, USDC per USTRY with 7 decimals. */
  poolPrice: bigint | null;
  /** Conversion and sweep are held for a take-out (decision 27). */
  held: boolean;
  readAt: number;
}

/** Camp value: USTRY at the RedStone NAV plus USDC fuel; null when NAV is unavailable. */
export function campValue(v: CampView): bigint | null {
  if (!v.nav) return null;
  return (v.bonds * v.nav.nav7) / 10_000_000n + v.fuel;
}
