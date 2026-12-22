/**
 * Which buy is due, from the chain's records alone. `play` runs the rule
 * over a model of the spending-limit policy and the swap guard; the rule
 * gets nothing else, so every step is a freshly started keeper.
 */
import {
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  PERIODS,
  maxAmount,
  nextRegularBuy,
  periodTotal,
  type Plan,
} from "@bondfire/core/entry";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { remainingAt, type Spending } from "../src/clock.ts";
import { MIN_BUY, UNIT } from "../src/constants.ts";
import {
  dueBuy,
  isDipAmount,
  leastBuy,
  markedAmount,
  regularSince,
  type BuyKind,
} from "../src/due.ts";

const NOW = 1_000_000;
const plan: Plan = { amount: 10n * UNIT, buys: 2, period: PERIOD_WEEK };
const DIP = 10n * UNIT - 1n;

const spending = (p: Plan, ...history: [bigint, number][]): Spending => ({
  limit: periodTotal(p),
  periodLedgers: p.period,
  history: history.map(([amount, ledger]) => ({ amount, ledger })),
});
const due = (p: Plan, ...history: [bigint, number][]) =>
  dueBuy(
    spending(p, ...history),
    p,
    { buys: history.length, last_buy_ledger: history.at(-1)?.[1] ?? 0 },
    NOW,
  );

describe("the mark that tells a dip buy from a regular one", () => {
  it("is an odd amount, never above what may be spent and never under 1 USDC", () => {
    expect(markedAmount("regular", 10n * UNIT)).toBe(10n * UNIT);
    expect(markedAmount("dip", 10n * UNIT)).toBe(DIP);
    expect(markedAmount("regular", DIP)).toBe(DIP - 1n);
    expect(markedAmount("dip", DIP)).toBe(DIP);
    // The smallest dip buy is one unit over 1 USDC, which could not carry the mark.
    expect(isDipAmount(MIN_BUY)).toBe(false);
    for (const kind of ["regular", "dip"] as const) {
      expect(markedAmount(kind, leastBuy(kind))).toBe(leastBuy(kind));
      expect(markedAmount(kind, leastBuy(kind) + 1n)).toBe(leastBuy(kind));
    }
    expect([leastBuy("regular"), leastBuy("dip")]).toEqual([MIN_BUY, MIN_BUY + 1n]);
  });
});

describe("dueBuy", () => {
  it("starts with the regular buy, then the dip buy, then nothing", () => {
    expect(due(plan)).toEqual({ kind: "regular", most: 10n * UNIT });
    expect(due(plan, [10n * UNIT, NOW - 5])).toEqual({ kind: "dip", most: 10n * UNIT });
    expect(due(plan, [10n * UNIT, NOW - 5], [DIP, NOW - 3])).toEqual({
      none: "bought_this_period",
    });
  });

  it("keeps what a small regular buy left of the amount due, before any dip buy", () => {
    // 1 USDC was in the camp when the keeper came: the other 9 are bought once they are there.
    for (const buys of [1, 2]) {
      expect(due({ ...plan, buys }, [UNIT, NOW - 5])).toEqual({ kind: "regular", most: 9n * UNIT });
    }
    expect(due(plan, [UNIT, NOW - 9], [4n * UNIT, NOW - 5])).toEqual({
      kind: "regular",
      most: 5n * UNIT,
    });
    // A dip buy spends its own share of the period.
    expect(due(plan, [6n * UNIT, NOW - 9], [DIP, NOW - 5])).toEqual({
      kind: "regular",
      most: 4n * UNIT,
    });
    // Less than the smallest buy is left.
    const all = [9n * UNIT + 2n, NOW - 5] as [bigint, number];
    expect(due({ ...plan, buys: 1 }, all)).toEqual({ none: "bought_this_period" });
    expect(due(plan, all)).toEqual({ kind: "dip", most: 10n * UNIT });
  });

  it("has no dip buy in a plan of one buy", () => {
    expect(due({ ...plan, buys: 1 }, [10n * UNIT, NOW - 5])).toEqual({
      none: "bought_this_period",
    });
  });

  it("counts a period to the ledger", () => {
    const one = { ...plan, buys: 1 };
    expect(due(one, [10n * UNIT, NOW - PERIOD_WEEK + 1])).toEqual({ none: "bought_this_period" });
    expect(due(one, [10n * UNIT, NOW - PERIOD_WEEK])).toMatchObject({ kind: "regular" });
  });

  it("does not let a late dip buy delay the next regular buy", () => {
    expect(due(plan, [10n * UNIT, NOW - PERIOD_WEEK], [DIP, NOW - 10])).toEqual({
      kind: "regular",
      most: 10n * UNIT,
    });
  });

  it("counts a buy that is newer than the run's ledger", () => {
    expect(due({ ...plan, buys: 1 }, [10n * UNIT, NOW + 2])).toEqual({
      none: "bought_this_period",
    });
  });

  it("buys nothing when the guard knows a buy that the history does not show", () => {
    const old = spending(plan, [10n * UNIT, NOW - 500]);
    expect(dueBuy(old, plan, { buys: 2, last_buy_ledger: NOW - 3 }, NOW)).toEqual({
      none: "history_unclear",
    });
    // A buy of an earlier pass, before the window, is no contradiction.
    const before = { buys: 1, last_buy_ledger: NOW - PERIOD_WEEK };
    expect(dueBuy(spending(plan), plan, before, NOW)).toMatchObject({ kind: "regular" });
  });

  it("dates the regular buy from the last regular one, not from a dip buy", () => {
    const since = (...history: [bigint, number][]) =>
      regularSince(spending(plan, ...history), plan.amount, NOW);
    expect(since([10n * UNIT, NOW - PERIOD_WEEK - 40], [DIP, NOW - 10])).toBe(NOW - 40);
    expect(since([10n * UNIT, NOW - 5])).toBeNull();
    expect(since()).toBeNull();
    // A small buy never took the room: the buy has been due all along.
    expect(since([UNIT, NOW - 5])).toBeNull();
  });
});

/**
 * Runs the rule every `step` ledgers; `isDip` says whether the pool is cheap
 * at a run, and `arrives` how much USDC comes in before it (always enough
 * unless given).
 */
function play(
  p: Plan,
  step: number,
  runs: number,
  isDip: (run: number) => boolean,
  arrives: (run: number) => bigint = () => 1_000n * UNIT,
) {
  let fuel = 0n;
  const s: Spending = { limit: periodTotal(p), periodLedgers: p.period, history: [] };
  const made: { kind: BuyKind; ledger: number; amount: bigint }[] = [];
  for (let run = 0; run < runs; run++) {
    const ledger = NOW + run * step;
    fuel += arrives(run);
    const stats = { buys: made.length, last_buy_ledger: made.at(-1)?.ledger ?? 0 };
    const d = dueBuy(s, p, stats, ledger);
    if (!("kind" in d) || (d.kind === "dip" && !isDip(run))) continue;
    const most = [remainingAt(s, ledger), d.most, fuel].reduce((a, b) => (a < b ? a : b));
    if (most < leastBuy(d.kind)) continue;
    const amount = markedAmount(d.kind, most);
    fuel -= amount;
    // The policy drops what left the window, then adds the buy.
    s.history = s.history.filter((e) => e.ledger > ledger - p.period);
    s.history.push({ amount, ledger });
    made.push({ kind: d.kind, ledger, amount });
  }
  return made;
}

describe("the rule over time", () => {
  it("makes the regular buy every period on time, with a dip buy late in each", () => {
    const daily: Plan = { amount: 2n * UNIT, buys: 2, period: PERIOD_DAY };
    // 96 runs a day; the pool is cheap only in the last runs of each day.
    const made = play(daily, PERIOD_DAY / 96, 96 * 5, (run) => run % 96 > 90);
    const regular = made.filter((m) => m.kind === "regular").map((m) => m.ledger);
    expect(regular).toEqual([0, 1, 2, 3, 4].map((d) => NOW + d * PERIOD_DAY));
    expect(made.filter((m) => m.kind === "dip")).toHaveLength(5);
  });

  it("makes every regular buy of a 1 USDC plan on time, however long the pool is cheap", () => {
    const smallest: Plan = { amount: MIN_BUY, buys: 2, period: PERIOD_DAY };
    const made = play(smallest, PERIOD_DAY / 96, 96 * 4, () => true);
    expect(made.map((m) => [m.kind, m.ledger])).toEqual(
      [0, 1, 2, 3].map((d) => ["regular", NOW + d * PERIOD_DAY]),
    );
  });

  it("buys the rest of the month's amount when 1 USDC came first", () => {
    const monthly: Plan = { amount: 25n * UNIT, buys: 1, period: PERIOD_MONTH };
    // 1 USDC is there at the first run and 100 arrive four runs later (an hour).
    const made = play(
      monthly,
      180,
      8,
      () => false,
      (run) => (run === 0 ? UNIT : run === 4 ? 100n * UNIT : 0n),
    );
    expect(made).toEqual([
      { kind: "regular", ledger: NOW, amount: UNIT },
      { kind: "regular", ledger: NOW + 720, amount: 24n * UNIT },
    ]);
  });

  it("spends at most the amount on regular buys and makes one dip buy in any period", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PERIODS),
        fc.constantFrom(1, 2),
        fc.bigInt({ min: MIN_BUY, max: 7n * UNIT }),
        fc.array(fc.boolean(), { minLength: 60, maxLength: 60 }),
        fc.integer({ min: 5, max: 20 }),
        fc.array(fc.bigInt({ min: 0n, max: 4n * UNIT }), { minLength: 60, maxLength: 60 }),
        (period, buys, wanted, dips, perPeriod, wood) => {
          const most = maxAmount(period, buys);
          const p = { amount: wanted < most ? wanted : most, buys, period };
          const step = Math.ceil(period / perPeriod);
          const made = play(
            p,
            step,
            60,
            (run) => dips[run] === true,
            (run) => wood[run] ?? 0n,
          );
          for (const [i, m] of made.entries()) {
            const window = made.slice(0, i + 1).filter((x) => x.ledger > m.ledger - period);
            const sum = (of: typeof made) => of.reduce((n, x) => n + x.amount, 0n);
            if (sum(window) > periodTotal(p)) return false;
            if (sum(window.filter((x) => x.kind === "regular")) > p.amount) return false;
            if (window.filter((x) => x.kind === "dip").length > 1) return false;
          }
          return buys === 2 || made.every((m) => m.kind === "regular");
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("the app's next buy (nextRegularBuy in packages/core)", () => {
  /** What the keeper would do at `ledger` with enough USDC in the camp. */
  const keeperAt = (p: Plan, history: [bigint, number][], ledger: number): BuyKind | null => {
    const s = spending(p, ...history);
    const last = history.reduce((n, [, l]) => Math.max(n, l), 0);
    const d = dueBuy(s, p, { buys: history.length, last_buy_ledger: last }, ledger);
    if ("none" in d) return null;
    const room = remainingAt(s, ledger);
    return (room < d.most ? room : d.most) < leastBuy(d.kind) ? null : d.kind;
  };
  const agree = (p: Plan, history: [bigint, number][]) => {
    const buys = history.map(([amount, ledger]) => ({ amount, ledger }));
    const next = nextRegularBuy(p, buys, NOW);
    expect(keeperAt(p, history, next.ledger)).toBe("regular");
    // Only a buy leaving the window can change the answer, so these ledgers stand for all.
    const before = [NOW, ...history.map(([, l]) => l + p.period)]
      .flatMap((l) => [l - 1, l])
      .filter((l) => l >= NOW && l < next.ledger);
    const kinds = before.map((l) => keeperAt(p, history, l));
    expect(kinds).not.toContain("regular");
    expect(next.dip).toBe(kinds.includes("dip"));
  };

  it("agrees with the keeper for a plan of 1 USDC a buy, which has no dip buy", () => {
    const one: Plan = { amount: UNIT, buys: 2, period: PERIOD_DAY };
    const bought: [bigint, number][] = [[UNIT, NOW - 100]];
    expect(keeperAt(one, bought, NOW)).toBeNull();
    expect(nextRegularBuy(one, [{ amount: UNIT, ledger: NOW - 100 }], NOW)).toEqual({
      ledger: NOW - 100 + PERIOD_DAY,
      dip: false,
    });
    agree(one, bought);
    agree(one, []);
    agree({ ...one, amount: 2n * UNIT }, [[2n * UNIT, NOW - 100]]);
    // Exactly 1 USDC of the period is left: too little for a marked dip buy.
    agree({ ...one, amount: 2n * UNIT }, [[3n * UNIT, NOW - 100]]);
  });

  it("agrees with the keeper for every plan and history", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PERIODS),
        fc.constantFrom(1, 2),
        fc.constantFrom(1n, 2n, 5n, 7n),
        fc.array(
          fc.tuple(
            fc.constantFrom(UNIT, UNIT + 1n, 2n * UNIT - 1n, 2n * UNIT, 5n * UNIT - 1n),
            fc.integer({ min: 1, max: 1_200 }),
          ),
          { maxLength: 3 },
        ),
        (period, buys, usdc, raw) => {
          const history = raw
            .map(([amount, back]): [bigint, number] => [
              amount,
              NOW - Math.floor((back * period) / 1000),
            ])
            .sort((a, b) => a[1] - b[1]);
          agree({ amount: usdc * UNIT, buys, period }, history);
        },
      ),
      { numRuns: 2_000 },
    );
  });
});
