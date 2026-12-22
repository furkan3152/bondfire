/**
 * Which buy a camp's plan allows now: a regular buy, the period's one dip
 * buy, or none. Regular buys spend up to the plan's amount in a period, in
 * one buy when the USDC is there; what a smaller buy left (a camp that held
 * 1 USDC when the keeper came) stays due and is bought once there is USDC
 * for it, so a small first deposit, or a gift, never uses up the period.
 * Decided from the chain alone (the spending-limit policy's history and the
 * swap guard's stats), so a restarted keeper, or a second one, comes to the
 * same answer.
 *
 * The chain records amounts and ledgers, not reasons, and once a regular
 * buy has left the window nothing in the ledgers tells whether the buy that
 * is still in it was a dip buy. So the keeper writes the kind into the
 * amount: a dip buy spends an odd number of USDC base units (one unit,
 * 0.0000001 USDC, below a whole amount), a regular buy an even number. A dip
 * buy of exactly 1 USDC, the contracts' smallest buy, could not carry the
 * mark: it would be read as a regular buy and take its place in the period.
 * So it is never made ({@link leastBuy}).
 */
import { MAX_BUYS, type Plan } from "@bondfire/core/entry";

import { allowanceSince, remainingAt, type Spending } from "./clock.ts";
import { MIN_BUY } from "./constants.ts";

export type BuyKind = "regular" | "dip";

/** Whether a buy of `amount` was marked as a dip buy. */
export function isDipAmount(amount: bigint): boolean {
  return amount % 2n === 1n;
}

/** The smallest buy of `kind` that the contracts accept and that carries its mark. */
export function leastBuy(kind: BuyKind): bigint {
  return kind === "dip" ? MIN_BUY + 1n : MIN_BUY;
}

/** The largest amount up to `most`, itself at least {@link leastBuy}, that is marked as `kind`. */
export function markedAmount(kind: BuyKind, most: bigint): bigint {
  return isDipAmount(most) === (kind === "dip") ? most : most - 1n;
}

/** The buy that is due and the most it may spend, or why none is. */
export type Due =
  { kind: BuyKind; most: bigint } | { none: "bought_this_period" | "history_unclear" };

/** The regular buys of `spending` against the plan's amount, without its dip buys. */
function regularOnly(spending: Spending, amount: bigint): Spending {
  return {
    limit: amount,
    periodLedgers: spending.periodLedgers,
    history: spending.history.filter((e) => !isDipAmount(e.amount)),
  };
}

/** The swap guard's `stats()`, as far as the rule needs it. */
export interface BuyStats {
  buys: number;
  last_buy_ledger: number;
}

/**
 * The ledger to judge at: the newest one either read has seen, so a buy that
 * landed after the run's ledger was read still counts.
 */
export function judgedAt(spending: Spending, ledger: number): number {
  return spending.history.reduce((n, e) => Math.max(n, e.ledger), ledger);
}

export function dueBuy(spending: Spending, plan: Plan, stats: BuyStats, ledger: number): Due {
  const at = judgedAt(spending, ledger);
  const since = at - plan.period;
  const window = spending.history.filter((e) => e.ledger > since);
  // The guard knows of a buy inside the window that the history does not
  // show: the two reads are of different ledgers. The next run reads again.
  const { buys, last_buy_ledger: last } = stats;
  if (buys > 0 && last > since && !window.some((e) => e.ledger === last)) {
    return { none: "history_unclear" };
  }
  if (remainingAt(spending, at) < MIN_BUY) return { none: "bought_this_period" };
  const left = remainingAt(regularOnly(spending, plan.amount), at);
  if (left >= MIN_BUY) return { kind: "regular", most: left };
  if (plan.buys === MAX_BUYS && !window.some((e) => isDipAmount(e.amount))) {
    return { kind: "dip", most: plan.amount };
  }
  return { none: "bought_this_period" };
}

/**
 * The ledger since which a regular buy has been due: when the earlier ones
 * last left room for it, or `null` when they never took that room.
 */
export function regularSince(spending: Spending, amount: bigint, ledger: number): number | null {
  return allowanceSince(regularOnly(spending, amount), ledger);
}
