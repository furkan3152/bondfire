import { describe, expect, it } from "vitest";

import {
  MAX_GRANT,
  MIN_AMOUNT,
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  UNIT,
  decodeKeeperInfo,
  decodeLastPlan,
  firstPossibleBuy,
  maxAmount,
  nextRegularBuy,
  passValidUntil,
  periodTotal,
  planError,
  samePlan,
  type BuyHistory,
} from "../../src/entry/index.ts";

const plan = (amount: bigint, buys = 1, period: number = PERIOD_WEEK) => ({ amount, buys, period });

describe("a plan's bounds (the vault's check_terms)", () => {
  it("allows 100 USDC a week or month and a seventh of it a day, shared by the buys", () => {
    expect(maxAmount(PERIOD_WEEK, 1)).toBe(1_000_000_000n);
    expect(maxAmount(PERIOD_MONTH, 2)).toBe(500_000_000n);
    expect(maxAmount(PERIOD_DAY, 1)).toBe(142_857_142n);
    expect(maxAmount(PERIOD_DAY, 2)).toBe(71_428_571n);
  });

  it("refuses at exactly one unit past each bound", () => {
    for (const period of [PERIOD_DAY, PERIOD_WEEK, PERIOD_MONTH] as const) {
      for (const buys of [1, 2]) {
        const most = maxAmount(period, buys);
        expect(planError(plan(most, buys, period))).toBeNull();
        expect(planError(plan(most + 1n, buys, period))).toBe("tooLarge");
      }
    }
    expect(planError(plan(MIN_AMOUNT))).toBeNull();
    expect(planError(plan(MIN_AMOUNT - 1n))).toBe("tooSmall");
    expect(planError(plan(UNIT, 0))).toBe("buys");
    expect(planError(plan(UNIT, 3))).toBe("buys");
    expect(planError(plan(UNIT, 1, PERIOD_WEEK + 1))).toBe("period");
  });

  it("totals the buys, and compares every term", () => {
    expect(periodTotal(plan(5n * UNIT, 2))).toBe(10n * UNIT);
    expect(samePlan(plan(UNIT), plan(UNIT))).toBe(true);
    expect(samePlan(plan(UNIT), plan(UNIT, 2))).toBe(false);
    expect(samePlan(plan(UNIT), plan(UNIT, 1, PERIOD_DAY))).toBe(false);
    expect(samePlan(plan(UNIT), plan(2n * UNIT))).toBe(false);
  });

  it("never asks for a pass longer than the vault accepts", () => {
    expect(passValidUntil(1000, 31)).toBeLessThan(1000 + MAX_GRANT);
    expect(passValidUntil(1000, 31)).toBeGreaterThan(1000 + MAX_GRANT - 100);
    expect(passValidUntil(1000, 7)).toBe(1000 + PERIOD_WEEK);
  });
});

describe("decodeKeeperInfo", () => {
  const raw = {
    agent_key_hash: new Uint8Array(32).fill(1),
    amount: 2n * UNIT,
    buy_rule: 3,
    buys: 2,
    max_price: 11_000_000n,
    pay_rule: 4,
    period: PERIOD_DAY,
    valid_until: 900,
  };

  it("reads the vault's keeper(), and null when there is none", () => {
    expect(decodeKeeperInfo(raw)).toEqual({
      agentKeyHash: raw.agent_key_hash,
      amount: 2n * UNIT,
      buyRule: 3,
      buys: 2,
      maxPrice: 11_000_000n,
      payRule: 4,
      period: PERIOD_DAY,
      validUntil: 900,
    });
    expect(decodeKeeperInfo(null)).toBeNull();
    expect(decodeKeeperInfo(undefined)).toBeNull();
  });

  it("throws on any other shape instead of guessing terms", () => {
    const older = { ...raw, amount: undefined };
    for (const bad of [
      "x",
      { ...older, weekly_limit: 10n * UNIT },
      { ...raw, period: 5 },
      { ...raw, buys: 3 },
      { ...raw, amount: 5 },
      { ...raw, amount: 1n },
      { ...raw, max_price: 0n },
      { ...raw, agent_key_hash: "aa" },
      { ...raw, valid_until: -1 },
    ]) {
      expect(() => decodeKeeperInfo(bad)).toThrow("the camp's pass cannot be read");
    }
  });
});

describe("firstPossibleBuy (the vault's opening_delay)", () => {
  const BUY = 1_000_000;
  const NOW = BUY + 5000;
  const history = (over: Partial<BuyHistory>): BuyHistory => ({
    buys: 1,
    lastBuyLedger: BUY,
    lastPlan: { period: PERIOD_WEEK, buys: 0, boughtPeriod: 0 },
    current: { period: PERIOD_WEEK, notBefore: 0 },
    ...over,
  });

  it("opens at once for a camp that never bought, whatever was granted before", () => {
    const never = { buys: 0, lastBuyLedger: 0 };
    expect(
      firstPossibleBuy(history({ ...never, lastPlan: null, current: null }), PERIOD_WEEK, NOW),
    ).toBe(NOW);
    expect(firstPossibleBuy(history(never), PERIOD_MONTH, NOW)).toBe(NOW);
  });

  it("keeps not_before when the period stays", () => {
    expect(firstPossibleBuy(history({}), PERIOD_WEEK, NOW)).toBe(NOW);
    const waiting = history({ current: { period: PERIOD_WEEK, notBefore: NOW + 77 } });
    expect(firstPossibleBuy(waiting, PERIOD_WEEK, NOW)).toBe(NOW + 77);
  });

  it("waits the longer of the new period and that of the plan that bought", () => {
    expect(firstPossibleBuy(history({}), PERIOD_DAY, NOW)).toBe(BUY + PERIOD_WEEK);
    expect(firstPossibleBuy(history({}), PERIOD_MONTH, NOW)).toBe(BUY + PERIOD_MONTH);
    const monthly = history({
      lastPlan: { period: PERIOD_MONTH, buys: 0, boughtPeriod: 0 },
      current: { period: PERIOD_MONTH, notBefore: 0 },
    });
    expect(firstPossibleBuy(monthly, PERIOD_DAY, NOW)).toBe(BUY + PERIOD_MONTH);
    // Long after the last buy nothing is left to wait for.
    const late = BUY + PERIOD_MONTH + 9;
    expect(firstPossibleBuy(monthly, PERIOD_DAY, late)).toBe(late);
  });

  it("does not wait for a plan that never bought", () => {
    // Weekly bought; monthly was tried and never did; back to weekly.
    const detour = history({
      lastPlan: { period: PERIOD_MONTH, buys: 1, boughtPeriod: PERIOD_WEEK },
      current: { period: PERIOD_MONTH, notBefore: BUY + PERIOD_MONTH },
    });
    expect(firstPossibleBuy(detour, PERIOD_WEEK, NOW)).toBe(BUY + PERIOD_WEEK);
    expect(firstPossibleBuy(detour, PERIOD_DAY, NOW)).toBe(BUY + PERIOD_WEEK);
  });

  it("counts a new grant after a revoke like a change of period", () => {
    expect(firstPossibleBuy(history({ current: null }), PERIOD_WEEK, NOW)).toBe(BUY + PERIOD_WEEK);
  });
});

describe("nextRegularBuy (the keeper's own rule, from the chain's record)", () => {
  const NOW = 2_000_000;
  const at = (daysAgo: number, amount: bigint) => ({ amount, ledger: NOW - daysAgo * PERIOD_DAY });
  const regular = (daysAgo: number) => at(daysAgo, 10n * UNIT);
  const dip = (daysAgo: number) => at(daysAgo, 10n * UNIT - 1n);
  const one = plan(10n * UNIT);
  const two = plan(10n * UNIT, 2);
  const days = (n: number) => NOW + n * PERIOD_DAY;

  it("is now with an empty window, else a period after a buy of the whole amount", () => {
    expect(nextRegularBuy(one, [], NOW)).toEqual({ ledger: NOW, dip: false });
    expect(nextRegularBuy(one, [regular(7)], NOW).ledger).toBe(NOW);
    expect(nextRegularBuy(one, [regular(1)], NOW)).toEqual({ ledger: days(6), dip: false });
  });

  it("is still due after a smaller buy, for the rest of the amount", () => {
    const small = at(1, UNIT);
    for (const p of [one, two]) {
      expect(nextRegularBuy(p, [small], NOW)).toEqual({ ledger: NOW, dip: false });
    }
    // Also when the amount was raised since; a dip buy counts for the total only.
    expect(nextRegularBuy(plan(25n * UNIT), [regular(1)], NOW).ledger).toBe(NOW);
    expect(nextRegularBuy(two, [small, dip(1)], NOW).ledger).toBe(NOW);
    // The rest was bought two days later: 1 USDC is due when the small buy leaves the window.
    expect(nextRegularBuy(one, [at(3, UNIT), at(1, 9n * UNIT)], NOW).ledger).toBe(days(4));
    // Under 1 USDC is left: nothing to buy with it.
    expect(nextRegularBuy(one, [at(1, 9n * UNIT + 2n)], NOW).ledger).toBe(days(6));
  });

  it("does not take a dip buy for the period's regular one", () => {
    expect(nextRegularBuy(two, [regular(1)], NOW)).toEqual({ ledger: days(6), dip: true });
    expect(nextRegularBuy(two, [regular(3), dip(1)], NOW)).toEqual({ ledger: days(4), dip: false });
    // The regular buy has left the window, the dip buy has not.
    expect(nextRegularBuy(two, [regular(8), dip(3)], NOW).ledger).toBe(NOW);
    expect(nextRegularBuy(two, [dip(3), regular(1)], NOW)).toEqual({ ledger: days(6), dip: true });
  });

  it("promises no dip buy of exactly 1 USDC, which the keeper cannot mark", () => {
    expect(nextRegularBuy(plan(UNIT, 2), [at(1, UNIT)], NOW).dip).toBe(false);
    expect(nextRegularBuy(plan(2n * UNIT, 2), [at(1, 2n * UNIT)], NOW).dip).toBe(true);
  });

  it("waits for room when dip buying was turned off after both buys", () => {
    expect(nextRegularBuy(one, [regular(3), dip(1)], NOW).ledger).toBe(days(6));
  });
});

describe("decodeLastPlan", () => {
  it("reads the vault's record and refuses another shape", () => {
    expect(decodeLastPlan({ period: PERIOD_DAY, buys: 2, bought_period: PERIOD_WEEK })).toEqual({
      period: PERIOD_DAY,
      buys: 2,
      boughtPeriod: PERIOD_WEEK,
    });
    expect(() => decodeLastPlan({ period: PERIOD_DAY })).toThrow("cannot be read");
    expect(() => decodeLastPlan(null)).toThrow("cannot be read");
  });
});
