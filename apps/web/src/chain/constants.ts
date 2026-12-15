/** Amounts, timing and view types without the Stellar SDK (loaded before it). */
export const UNIT = 10_000_000n;
/** XLM the entry wallet keeps for its own fees (SPEC conventions). */
export const FEE_FLOAT = 3n * UNIT;
/**
 * The funding minimum `N` shown on `Add wood` (decision 27): the account
 * reserve (1), the USDC and USTRY trustlines (0.5 each), the fee float (3)
 * and the camp deploy and keeper-pass rent and fees, rounded up.
 */
export const FUNDING_MIN = 9n * UNIT;
/** Judge path, step 3: at most 25 USDC is converted on testnet. */
export const TESTNET_CONVERT_MAX = 25n * UNIT;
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
  nav: { nav7: bigint; timestamp: number } | null;
  /** Spot price of the pool, USDC per USTRY with 7 decimals. */
  poolPrice: bigint | null;
  readAt: number;
}

export const toUnits = (decimal: string) => {
  const [w = "0", f = ""] = decimal.split(".");
  return BigInt(w) * UNIT + BigInt(f.padEnd(7, "0").slice(0, 7));
};
export const toDecimal = (units: bigint) => {
  const s = units.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7)}`;
};
