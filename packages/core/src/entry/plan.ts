/**
 * A keeper's pass is a plan: `amount` per buy, `buys` per period (1, or 2
 * with dip buying) and a `period`. This is the vault's own arithmetic
 * (`contracts/core/vault`: `check_terms`, `opening_delay`), kept in one
 * place for the app, the scripts and the keeper, with no SDK import.
 */

/** Ledgers of a daily, weekly and monthly (30-day) plan; the vault accepts no other period. */
export const PERIOD_DAY = 17_280;
export const PERIOD_WEEK = 120_960;
export const PERIOD_MONTH = 518_400;
export type Period = typeof PERIOD_DAY | typeof PERIOD_WEEK | typeof PERIOD_MONTH;
export const PERIODS: readonly Period[] = [PERIOD_DAY, PERIOD_WEEK, PERIOD_MONTH];

/** The least one buy may spend: 1 USDC (vault `MIN_AMOUNT`). */
export const MIN_AMOUNT = 10_000_000n;
/** Buys per period with dip buying on (vault `MAX_BUYS`). */
export const MAX_BUYS = 2;
/** The longest a pass may run, in ledgers: 31 days (vault `MAX_GRANT`). */
export const MAX_GRANT = 535_680;
/** Every deployment's `max_weekly_limit`: 100 USDC. */
export const MAX_WEEKLY_LIMIT = 1_000_000_000n;

export interface Plan {
  /** The most one buy may spend, in USDC base units. */
  amount: bigint;
  /** 1, or 2 with dip buying. A period's buys total at most `amount * buys`. */
  buys: number;
  /** Length of the rolling window in ledgers. */
  period: number;
}

export function isPeriod(period: number): period is Period {
  return (PERIODS as readonly number[]).includes(period);
}

/** The most a plan may spend in any `period` ledgers. */
export function periodTotal(plan: Plan): bigint {
  return plan.amount * BigInt(plan.buys);
}

/**
 * The largest `amount` the vault accepts: `max_weekly_limit` in a week or 30
 * days, a seventh of it in a day, shared by the plan's buys.
 */
export function maxAmount(period: Period, buys: number, maxWeeklyLimit = MAX_WEEKLY_LIMIT): bigint {
  const total = period === PERIOD_DAY ? maxWeeklyLimit / 7n : maxWeeklyLimit;
  return total / BigInt(buys);
}

/** Why the vault would refuse a plan (`InvalidPeriod` 5312, `InvalidLimit` 5304), or null. */
export type PlanError = "period" | "buys" | "tooSmall" | "tooLarge";

export function planError(plan: Plan, maxWeeklyLimit = MAX_WEEKLY_LIMIT): PlanError | null {
  if (!isPeriod(plan.period)) return "period";
  if (plan.buys !== 1 && plan.buys !== MAX_BUYS) return "buys";
  if (plan.amount < MIN_AMOUNT) return "tooSmall";
  if (plan.amount > maxAmount(plan.period, plan.buys, maxWeeklyLimit)) return "tooLarge";
  return null;
}

export function samePlan(a: Plan, b: Plan): boolean {
  return a.amount === b.amount && a.buys === b.buys && a.period === b.period;
}

/** The vault's `keeper()`: the pass as the chain holds it. */
export interface KeeperInfo extends Plan {
  buyRule: number;
  payRule: number;
  /** sha256 of the keeper's public key. */
  agentKeyHash: Uint8Array;
  maxPrice: bigint;
  /** The vault refuses a keeper buy at or after this ledger. */
  validUntil: number;
}

/**
 * Decodes the native value of the vault's `keeper()`. Null when the camp has
 * no keeper. Throws on any other shape (an older vault's `weekly_limit`, a
 * wrong server): a pass that cannot be read is never guessed.
 */
export function decodeKeeperInfo(raw: unknown): KeeperInfo | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new Error("the camp's pass cannot be read");
  const k = raw as Record<string, unknown>;
  const info = {
    buyRule: k.buy_rule,
    payRule: k.pay_rule,
    agentKeyHash: k.agent_key_hash,
    amount: k.amount,
    buys: k.buys,
    period: k.period,
    maxPrice: k.max_price,
    validUntil: k.valid_until,
  };
  if (
    !isLedger(info.buyRule) ||
    !isLedger(info.payRule) ||
    !(info.agentKeyHash instanceof Uint8Array) ||
    typeof info.amount !== "bigint" ||
    !isLedger(info.buys) ||
    !isLedger(info.period) ||
    typeof info.maxPrice !== "bigint" ||
    !isLedger(info.validUntil) ||
    info.maxPrice <= 0n ||
    !isPeriod(info.period) ||
    (info.buys !== 1 && info.buys !== MAX_BUYS) ||
    info.amount < MIN_AMOUNT
  ) {
    throw new Error("the camp's pass cannot be read");
  }
  return info as KeeperInfo;
}

function isLedger(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** The vault's `LastPlan`: what it remembers of earlier plans, also after a revoke. */
export interface LastPlan {
  /** Period of the plan whose rules were installed last. */
  period: number;
  /** The camp's lifetime buys when they were installed. */
  buys: number;
  /** Period of the last plan before it that bought; 0 when none did. */
  boughtPeriod: number;
}

/** Decodes the native value of the vault's `LastPlan`; throws on any other shape. */
export function decodeLastPlan(raw: unknown): LastPlan {
  const p = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const { period, buys, bought_period: boughtPeriod } = p;
  if (!isLedger(period) || !isLedger(buys) || !isLedger(boughtPeriod)) {
    throw new Error("the camp's last plan cannot be read");
  }
  return { period, buys, boughtPeriod };
}

/** What the chain holds that decides when a new pass may first buy. */
export interface BuyHistory {
  /** The swap guard's `stats()`. */
  buys: number;
  lastBuyLedger: number;
  /** The vault's record; null when it never installed a plan. */
  lastPlan: LastPlan | null;
  /** The pass in force and its rule's `not_before`; null without a pass. */
  current: { period: number; notBefore: number } | null;
}

/**
 * The first ledger at which the chain accepts a buy under a pass of `period`
 * signed now: the guard's `not_before` after the call, or `ledger` when that
 * has passed. The same period changes the terms in place and keeps
 * `not_before`. Another period, or a new grant, opens at the last buy plus
 * the longer of the new period and the period of the plan that made that
 * buy; a camp that never bought opens at once. A plan that never bought
 * does not lengthen the wait.
 */
export function firstPossibleBuy(history: BuyHistory, period: number, ledger: number): number {
  const { buys, lastBuyLedger, lastPlan, current } = history;
  if (current !== null && current.period === period) return Math.max(current.notBefore, ledger);
  if (buys === 0) return ledger;
  const bought =
    lastPlan === null ? 0 : buys > lastPlan.buys ? lastPlan.period : lastPlan.boughtPeriod;
  return Math.max(lastBuyLedger + Math.max(period, bought), ledger);
}

/** One buy in the plan's window, as the spending limit records it. */
export interface PlanBuy {
  amount: bigint;
  ledger: number;
}

/**
 * When the keeper's next regular buy can come under `plan`, from the buys the
 * spending limit has recorded: the first ledger, from `ledger` on, at which
 * the regular buys of the last `period` ledgers leave at least 1 USDC of the
 * plan's amount, and the plan's total has room for it. `dip`: before that,
 * the plan's dip buy is still open. The keeper (packages/keeper/src/due.ts) marks a dip buy by an odd
 * number of base units; the chain itself knows no kinds.
 */
export function nextRegularBuy(
  plan: Plan,
  buys: readonly PlanBuy[],
  ledger: number,
): { ledger: number; dip: boolean } {
  const isDip = (b: PlanBuy) => b.amount % 2n === 1n;
  const dueAt = (at: number): "regular" | "dip" | null => {
    const window = buys.filter((b) => b.ledger > at - plan.period);
    const sum = (of: readonly PlanBuy[]) => of.reduce((n, b) => n + b.amount, 0n);
    const room = periodTotal(plan) - sum(window);
    if (room < MIN_AMOUNT) return null;
    if (plan.amount - sum(window.filter((b) => !isDip(b))) >= MIN_AMOUNT) return "regular";
    // The keeper makes no dip buy of exactly 1 USDC: it could not mark it.
    const markable = plan.amount > MIN_AMOUNT && room > MIN_AMOUNT;
    return plan.buys === MAX_BUYS && markable && !window.some(isDip) ? "dip" : null;
  };
  const frees = buys.map((b) => b.ledger + plan.period).filter((l) => l > ledger);
  let dip = false;
  for (const at of [ledger, ...frees.sort((a, b) => a - b)]) {
    const due = dueAt(at);
    if (due === "regular") return { ledger: at, dip };
    if (due === "dip") dip = true;
  }
  // Not reached: once every buy has left the window, a regular one is due.
  throw new Error("the plan cannot be read");
}
