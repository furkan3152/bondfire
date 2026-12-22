/** The keeper's pass sheet's choices: plans, typed amounts, end dates and the home screen's lines. */
import {
  LEDGERS_PER_DAY,
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  UNIT,
  passValidUntil,
  type BuyHistory,
} from "@bondfire/core/entry";
import { describe, expect, it } from "vitest";

import type { KeeperPass } from "../src/chain/constants.ts";
import { dayDate } from "../src/ui/common.tsx";
import {
  DEFAULT_PLAN,
  buysLeft,
  capToSign,
  changed,
  datesHold,
  endChoices,
  endOf,
  endsAfterFirstBuy,
  firstBuyOf,
  formOf,
  mostlyWaits,
  planOfForm,
  planText,
  presets,
  renewLine,
  woodLasts,
} from "../src/ui/plan.ts";
import { STRINGS as t } from "../src/ui/strings.ts";

const plan = (amount: bigint, buys: number, period: number) => ({
  amount: amount * UNIT,
  buys,
  period,
});
const NOW = 6_400_000;
const AT = Date.UTC(2026, 11, 21, 6);
const DAY = LEDGERS_PER_DAY;

describe("the plan a new pass asks for", () => {
  it("starts from every week, $10, dip buying off", () => {
    expect(planOfForm(formOf(null))).toEqual(plan(10n, 1, PERIOD_WEEK));
    expect(DEFAULT_PLAN).toEqual(plan(10n, 1, PERIOD_WEEK));
  });

  it("starts from the pass in force when there is one", () => {
    for (const p of [plan(2n, 2, PERIOD_DAY), plan(7n, 1, PERIOD_MONTH), plan(25n, 1, PERIOD_WEEK)])
      expect(planOfForm(formOf(p))).toEqual(p);
    expect(formOf(plan(7n, 1, PERIOD_WEEK)).custom).toBe("7");
  });

  it("offers $1 $2 $5 a day and $5 $10 $25 a week or month, all inside the bounds", () => {
    expect(presets(PERIOD_DAY, false)).toEqual([1n, 2n, 5n]);
    expect(presets(PERIOD_WEEK, true)).toEqual([5n, 10n, 25n]);
    expect(presets(PERIOD_MONTH, false)).toEqual([5n, 10n, 25n]);
    for (const period of [PERIOD_DAY, PERIOD_WEEK, PERIOD_MONTH] as const)
      for (const dip of [false, true])
        for (const dollars of presets(period, dip))
          expect(planOfForm({ period, dollars, custom: null, dip })).not.toBeNull();
  });

  it("starts at $2 with dip buying: the keeper makes no dip buy of exactly $1", () => {
    const dollar = { period: PERIOD_DAY, dollars: 1n, custom: null, dip: false } as const;
    expect(planOfForm(dollar)).toEqual(plan(1n, 1, PERIOD_DAY));
    expect(presets(PERIOD_DAY, true)).toEqual([2n, 5n]);
    expect(planOfForm(changed(dollar, { dip: true }))).toEqual(plan(2n, 2, PERIOD_DAY));
    expect(planOfForm({ ...dollar, custom: "1", dip: true })).toBeNull();
  });

  it("never carries an amount into a period that does not offer it", () => {
    const weekly = formOf(null);
    expect(planOfForm(changed(weekly, { period: PERIOD_DAY }))).toEqual(plan(2n, 1, PERIOD_DAY));
    const five = changed({ ...weekly, dollars: 5n }, { period: PERIOD_DAY });
    expect(planOfForm(five)).toEqual(plan(5n, 1, PERIOD_DAY));
    // A typed amount stays as typed, and is refused when it is too much for a day.
    expect(planOfForm(changed({ ...weekly, custom: "40" }, { period: PERIOD_DAY }))).toBeNull();
  });
});

describe("a typed amount", () => {
  const typed = (custom: string, period: typeof PERIOD_DAY | typeof PERIOD_WEEK, dip = false) =>
    planOfForm({ period, dollars: 10n, custom, dip })?.amount ?? null;

  it("is a whole dollar amount inside the chain's bounds, halved by dip buying", () => {
    expect(typed("1", PERIOD_WEEK)).toBe(UNIT);
    expect(typed("100", PERIOD_WEEK)).toBe(100n * UNIT);
    expect(typed("101", PERIOD_WEEK)).toBeNull();
    expect(typed("50", PERIOD_WEEK, true)).toBe(50n * UNIT);
    expect(typed("51", PERIOD_WEEK, true)).toBeNull();
    expect(typed("14", PERIOD_DAY)).toBe(14n * UNIT);
    expect(typed("15", PERIOD_DAY)).toBeNull();
    expect(typed("8", PERIOD_DAY, true)).toBeNull();
  });

  it("is refused when it is not a plain whole number", () => {
    for (const bad of ["", "0", "2.5", "1e1", "-3", "$5", "0x5"])
      expect(typed(bad, PERIOD_WEEK)).toBeNull();
  });
});

describe("a plan in words", () => {
  it("names the amount, the period and the second buy", () => {
    expect(planText(plan(2n, 2, PERIOD_DAY), t)).toBe("Up to $2 a day, and one more $2 on a dip");
    expect(planText(plan(10n, 1, PERIOD_WEEK), t)).toBe("Up to $10 a week");
    expect(planText(plan(10n, 1, PERIOD_MONTH), t)).toBe("Up to $10 a month (30 days)");
    expect(planText({ amount: 25_000_000n, buys: 1, period: PERIOD_WEEK }, t)).toBe(
      "Up to $2.50 a week",
    );
  });
});

const keeper = (over: Partial<KeeperPass> = {}): KeeperPass => ({
  ...DEFAULT_PLAN,
  maxPrice: 11_000_000n,
  validUntil: NOW + 20 * DAY,
  agentKeyHash: "",
  notBefore: 0,
  state: "inForce",
  ...over,
});
/** A camp whose pass bought once, a day ago. */
const bought = (k: KeeperPass) => ({
  keeper: k,
  planBuys: [{ amount: k.amount, ledger: NOW - DAY }],
  history: {
    buys: 1,
    lastBuyLedger: NOW - DAY,
    lastPlan: { period: k.period, buys: 0, boughtPeriod: 0 },
    current: { period: k.period, notBefore: 0 },
  } satisfies BuyHistory,
});

describe("the first buy shown before signing", () => {
  it("waits out the longer period after a change", () => {
    const monthly = bought(keeper({ period: PERIOD_MONTH }));
    expect(firstBuyOf(monthly, plan(2n, 1, PERIOD_DAY), NOW)).toEqual({
      ledger: NOW + 29 * DAY,
      dip: false,
    });
    expect(firstBuyOf(bought(keeper()), plan(2n, 1, PERIOD_DAY), NOW)?.ledger).toBe(NOW + 6 * DAY);
  });

  it("counts this period's buy when only the terms change", () => {
    const week = bought(keeper());
    expect(firstBuyOf(week, plan(10n, 1, PERIOD_WEEK), NOW)).toEqual({
      ledger: NOW + 6 * DAY,
      dip: false,
    });
    // Dip buying turned on: the second buy may come sooner.
    expect(firstBuyOf(week, plan(10n, 2, PERIOD_WEEK), NOW)?.dip).toBe(true);
    // Less than $1 of the new total would be left: it may not.
    expect(firstBuyOf(week, plan(5n, 2, PERIOD_WEEK), NOW)?.dip).toBe(false);
  });

  it("is now for a camp that never bought, and unknown when the records are", () => {
    const view = { keeper: null, planBuys: [] };
    const never = { buys: 0, lastBuyLedger: 0, lastPlan: null, current: null };
    expect(firstBuyOf({ ...view, history: never }, DEFAULT_PLAN, NOW)?.ledger).toBe(NOW);
    expect(firstBuyOf({ ...view, history: null }, DEFAULT_PLAN, NOW)).toBeNull();
  });
});

describe("the end dates offered", () => {
  it("never come before the first buy", () => {
    expect(endChoices(NOW, NOW)).toEqual([7, 14, 28, 31]);
    expect(endChoices(NOW, NOW + 6 * DAY)).toEqual([7, 14, 28, 31]);
    expect(endChoices(NOW, NOW + 7 * DAY)).toEqual([14, 28, 31]);
    expect(endChoices(NOW, NOW + 29 * DAY)).toEqual([31]);
    // The longest wait there is, right after a buy: one end is always left.
    expect(endChoices(NOW, NOW + PERIOD_MONTH)).toEqual([31]);
    for (let wait = 0; wait <= 30; wait++)
      for (const days of endChoices(NOW, NOW + wait * DAY))
        expect(passValidUntil(NOW, days)).toBeGreaterThan(NOW + wait * DAY);
    expect(endsAfterFirstBuy(NOW + DAY, NOW + DAY)).toBe(false);
  });

  it("start at 28 days, or the longest for a month or a long wait, and keep a choice", () => {
    expect(endOf(null, [7, 14, 28, 31], PERIOD_WEEK, NOW, 0)).toBe(28);
    expect(endOf(null, [7, 14, 28, 31], PERIOD_MONTH, NOW, 0)).toBe(31);
    expect(endOf(null, [31], PERIOD_WEEK, NOW, 0)).toBe(31);
    expect(endOf(14, [7, 14, 28, 31], PERIOD_WEEK, NOW, 0)).toBe(14);
    expect(endOf(14, [28, 31], PERIOD_WEEK, NOW, 0)).toBe(28);
    expect(endOf(14, [], PERIOD_WEEK, NOW, 0)).toBeNull();
  });

  it("never start before the end of the pass in force", () => {
    const all = [7, 14, 28, 31];
    // A 31-day pass signed two days ago ends after 28 days from now.
    const long = passValidUntil(NOW - 2 * DAY, 31);
    expect(endOf(null, all, PERIOD_WEEK, NOW, long)).toBe(31);
    // Four days in, 28 days from now is later than its end; an ended pass changes nothing.
    expect(endOf(null, all, PERIOD_WEEK, NOW, passValidUntil(NOW - 4 * DAY, 31))).toBe(28);
    expect(endOf(null, all, PERIOD_WEEK, NOW, NOW - DAY)).toBe(28);
    // An earlier end is still the owner's to choose.
    expect(endOf(7, all, PERIOD_WEEK, NOW, long)).toBe(7);
  });
});

describe("the home screen", () => {
  it("counts the buys the wood lasts", () => {
    expect(woodLasts({ keeper: keeper(plan(2n, 1, PERIOD_DAY)), fuel: 192_000_000n }, t)).toBe(
      "$19.20 lasts 9 more buys",
    );
    expect(woodLasts({ keeper: keeper(), fuel: 3n * UNIT }, t)).toBe(
      "$3.00 is enough for one smaller buy",
    );
    expect(woodLasts({ keeper: keeper(), fuel: UNIT - 1n }, t)).toBeNull();
    expect(woodLasts({ keeper: null, fuel: 50n * UNIT }, t)).toBeNull();
    expect(buysLeft(20n * UNIT, DEFAULT_PLAN)).toBe(2n);
  });

  it("asks for a renewal in a pass's last three days and after its end", () => {
    const view = (over: Partial<KeeperPass>) => ({
      keeper: keeper(over),
      ledger: NOW,
      ledgerAt: AT,
      pace: 5,
    });
    expect(renewLine(view({ validUntil: NOW + 3 * DAY + 1 }), t)).toBeNull();
    expect(renewLine(view({ validUntil: NOW + 2 * DAY }), t)).toBe(
      t.endsSoon(dayDate(AT + 2 * 86_400_000)),
    );
    expect(renewLine(view({ validUntil: NOW - 1, state: "ended" }), t)).toBe(t.endedRenew);
    expect(renewLine({ ...view({}), keeper: null }, t)).toBeNull();
  });
});

describe("the price cap shown, checked again at the signature", () => {
  const shown = 11_169_000n;
  it("is never over the one on the sheet", () => {
    expect(capToSign(shown, 11_000_000n)).toBe(11_000_000n);
    expect(capToSign(shown, shown)).toBe(shown);
    // Up by at most half a percent: the shown cap still has room, so it is signed.
    expect(capToSign(shown, shown + 55_845n)).toBe(shown);
    expect(capToSign(shown, shown + 55_846n)).toBeNull();
    // The cap taken from a dip against the one from the target.
    expect(capToSign(10_936_000n, shown)).toBeNull();
  });
});

describe("a pass that mostly waits", () => {
  it("is named after a change from a monthly to a daily plan, not from a weekly one", () => {
    const end = (days: number) => passValidUntil(NOW, days);
    expect(mostlyWaits(NOW, NOW + 30 * DAY, end(31))).toBe(true);
    expect(mostlyWaits(NOW, NOW + 7 * DAY, end(28))).toBe(false);
    expect(mostlyWaits(NOW, NOW, end(7))).toBe(false);
  });
});

describe("the dates shown, checked again at the signature", () => {
  const week = bought(keeper()).history;
  const daily = plan(2n, 1, PERIOD_DAY);
  const first = NOW + 6 * DAY;
  const shown = { buys: 1, first };
  const wanted = { plan: daily, validUntil: NOW + 14 * DAY };

  it("hold while nothing changed, also a few ledgers later", () => {
    expect(datesHold({ ledger: NOW + 30, history: week }, wanted, shown)).toBe(true);
    const never = { buys: 0, lastBuyLedger: 0, lastPlan: null, current: null };
    const now = { ledger: NOW + 30, history: never };
    expect(datesHold(now, wanted, { buys: 0, first: NOW })).toBe(true);
  });

  it("do not hold once the keeper has bought", () => {
    const again = { ...week, buys: 2, lastBuyLedger: NOW + 10 };
    expect(datesHold({ ledger: NOW + 30, history: again }, wanted, shown)).toBe(false);
    // The same period keeps the chain's opening, so only the count of buys tells.
    const renewal = { plan: DEFAULT_PLAN, validUntil: NOW + 28 * DAY };
    expect(datesHold({ ledger: NOW + 30, history: week }, renewal, shown)).toBe(true);
    expect(datesHold({ ledger: NOW + 30, history: again }, renewal, shown)).toBe(false);
  });

  it("do not hold when the chain opens later, or the end leaves no room", () => {
    const later = { ...week, lastBuyLedger: week.lastBuyLedger + DAY };
    expect(datesHold({ ledger: NOW + 30, history: later }, wanted, shown)).toBe(false);
    const short = { plan: daily, validUntil: first + 100 };
    expect(datesHold({ ledger: NOW + 30, history: week }, short, shown)).toBe(false);
  });
});
