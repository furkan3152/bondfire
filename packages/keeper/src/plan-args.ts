/** The CLI's plan options, `--every`, `--amount` and `--dip`, as a plan the vault and the keeper accept. */
import {
  MAX_BUYS,
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  maxAmount,
  planError,
  toDecimal,
  toUnits,
  type Period,
  type Plan,
} from "@bondfire/core/entry";

import { leastBuy } from "./due.ts";

/** Amount in USDC (decimal string) to base units, without floats. */
export function parseAmount(text: string | undefined): bigint {
  try {
    return toUnits(text ?? "");
  } catch {
    throw new Error("--amount must be a USDC amount, e.g. 2.5");
  }
}

const EVERY: Record<string, Period> = {
  day: PERIOD_DAY,
  week: PERIOD_WEEK,
  month: PERIOD_MONTH,
};
export const everyOf = (period: number) =>
  Object.entries(EVERY).find(([, p]) => p === period)?.[0] ?? `${String(period)} ledgers`;

/** The plan of `--every`, `--amount` and `--dip`, refused here when the vault would refuse it. */
export function parsePlan(every: string, amount: string | undefined, dip: boolean): Plan {
  const period = EVERY[every];
  if (period === undefined) throw new Error("--every must be day, week or month");
  const buys = dip ? MAX_BUYS : 1;
  const plan = { amount: parseAmount(amount ?? "10"), buys, period };
  if (planError(plan) !== null) {
    throw new Error(
      `--amount must be 1 to ${toDecimal(maxAmount(period, buys))} USDC a buy for this plan`,
    );
  }
  if (dip && plan.amount < leastBuy("dip")) {
    throw new Error(
      "with --dip, --amount must be over 1 USDC: the keeper makes no dip buy of 1 USDC",
    );
  }
  return plan;
}
