/**
 * The keeper's pass sheet's rules without React or the Stellar SDK: the
 * plans it offers, what a typed amount means, the end dates it may offer,
 * and what a plan means for the home screen.
 */
import {
  LEDGERS_PER_DAY,
  MAX_BUYS,
  MIN_AMOUNT,
  PASS_DAYS,
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  UNIT,
  firstPossibleBuy,
  ledgerDate,
  maxAmount,
  nextRegularBuy,
  passValidUntil,
  type BuyHistory,
  type Period,
  type Plan,
} from "@bondfire/core/entry";

import type { CampView } from "../chain/constants.ts";
import { dayDate, usd } from "./common.tsx";
import type { T } from "./strings.ts";

/** What a new pass starts from: every week, $10, dip buying off. */
export const DEFAULT_PLAN: Plan = { amount: 10n * UNIT, buys: 1, period: PERIOD_WEEK };

/**
 * The least a buy may be, in whole dollars. The keeper makes no dip buy of
 * exactly $1 (packages/keeper/src/due.ts), so a plan with dip buying starts
 * at $2 and never promises a buy that cannot come.
 */
export function minDollars(dip: boolean): bigint {
  return dip ? 2n : 1n;
}

/** The amounts offered for a period, in whole dollars. */
export function presets(period: number, dip: boolean): bigint[] {
  const all = period === PERIOD_DAY ? [1n, 2n, 5n] : [5n, 10n, 25n];
  return all.filter((n) => n >= minDollars(dip));
}

/** The amount a period starts from when the one chosen before is not offered for it. */
const START: Record<Period, bigint> = {
  [PERIOD_DAY]: 2n,
  [PERIOD_WEEK]: 10n,
  [PERIOD_MONTH]: 10n,
};

/** The most a buy may be, in whole dollars (the vault's bound, rounded down). */
export function maxDollars(period: Period, dip: boolean): bigint {
  return maxAmount(period, dip ? MAX_BUYS : 1) / UNIT;
}

/** What the sheet's choices are; `custom` is the typed amount, null while a preset is chosen. */
export interface PlanForm {
  period: Period;
  dollars: bigint;
  custom: string | null;
  dip: boolean;
}

/** The form for a pass in force, or for a new pass. */
export function formOf(plan: Plan | null): PlanForm {
  const p = plan ?? DEFAULT_PLAN;
  const period = p.period as Period;
  const dollars = p.amount / UNIT;
  const dip = p.buys === MAX_BUYS;
  const preset = dollars * UNIT === p.amount && presets(period, dip).includes(dollars);
  return { period, dollars, custom: preset ? null : String(dollars), dip };
}

/**
 * The form with another period, or with dip buying switched; a preset that is
 * no longer offered becomes the period's start.
 */
export function changed(form: PlanForm, to: Partial<Pick<PlanForm, "period" | "dip">>): PlanForm {
  const next = { ...form, ...to };
  const keep = next.custom !== null || presets(next.period, next.dip).includes(next.dollars);
  return { ...next, dollars: keep ? next.dollars : START[next.period] };
}

/** The plan the form asks for, or null when its amount is not a whole dollar inside the bounds. */
export function planOfForm(form: PlanForm): Plan | null {
  const text = form.custom?.trim() ?? String(form.dollars);
  if (!/^\d{1,6}$/.test(text)) return null;
  const dollars = BigInt(text);
  if (dollars < minDollars(form.dip)) return null;
  if (dollars > maxDollars(form.period, form.dip)) return null;
  return { amount: dollars * UNIT, buys: form.dip ? MAX_BUYS : 1, period: form.period };
}

/**
 * When a pass with this plan could first buy: the chain's answer
 * ({@link firstPossibleBuy}) and, for new terms of the period in force, the
 * keeper's regular buys of the period, already made. `dip`: a second buy, on
 * a dip, could still come sooner. Null when the chain's records are not known.
 */
export function firstBuyOf(
  v: Pick<CampView, "keeper" | "planBuys" | "history">,
  plan: Plan,
  ledger: number,
): { ledger: number; dip: boolean } | null {
  if (v.history === null) return null;
  const chain = firstPossibleBuy(v.history, plan.period, ledger);
  // Another period starts with an empty record; the same one keeps it.
  const kept = v.keeper?.period === plan.period ? v.planBuys : [];
  return nextRegularBuy(plan, kept, chain);
}

/** The days a pass may run, shortest first; the last is the longest the vault accepts. */
const END_DAYS = [7, 14, PASS_DAYS, 31] as const;

/** A pass must stay open at least this long after its first possible buy: half a day. */
const ROOM_TO_BUY = LEDGERS_PER_DAY / 2;

/** Whether a pass that ends at `validUntil` leaves room for its first buy. */
export function endsAfterFirstBuy(validUntil: number, firstBuy: number): boolean {
  return validUntil - firstBuy >= ROOM_TO_BUY;
}

/**
 * The end dates offered (in days from `ledger`): none that comes before the
 * pass's first possible buy.
 */
export function endChoices(ledger: number, firstBuy: number): number[] {
  return END_DAYS.filter((days) => endsAfterFirstBuy(passValidUntil(ledger, days), firstBuy));
}

/**
 * The end that is used: the chosen one while it is offered, otherwise 28
 * days, and the longest one for a monthly plan or when 28 days is too short,
 * from `ledger` or for the pass in force (it ends at `current`, 0 without
 * one): a renewal never shortens it unless the owner chooses so. Null when
 * no end leaves room for a buy.
 */
export function endOf(
  chosen: number | null,
  choices: number[],
  period: number,
  ledger: number,
  current: number,
): number | null {
  if (chosen !== null && choices.includes(chosen)) return chosen;
  const enough = passValidUntil(ledger, PASS_DAYS) >= current;
  if (period !== PERIOD_MONTH && enough && choices.includes(PASS_DAYS)) return PASS_DAYS;
  return choices.at(-1) ?? null;
}

/** Whole dollars without cents, anything else with them. */
const dollars = (units: bigint): string =>
  units % UNIT === 0n ? String(units / UNIT) : usd(units);

/** A plan in words, e.g. "Up to $2 a day, and one more $2 on a dip". */
export function planText(plan: Plan, t: T): string {
  const amount = dollars(plan.amount);
  const each = t.upTo(
    amount,
    plan.period === PERIOD_DAY ? "day" : plan.period === PERIOD_WEEK ? "week" : "month",
  );
  return plan.buys === MAX_BUYS ? t.andOneMore(each, amount) : each;
}

/** Days before its end from which the app asks the owner to renew a pass. */
export const REMIND_DAYS = 3;

/** The home screen's reminder to renew a pass that has ended or ends soon; null otherwise. */
export function renewLine(
  v: Pick<CampView, "keeper" | "ledger" | "ledgerAt" | "pace">,
  t: T,
): string | null {
  if (v.keeper === null) return null;
  if (v.keeper.state === "ended") return t.endedRenew;
  if (v.keeper.validUntil - v.ledger > REMIND_DAYS * LEDGERS_PER_DAY) return null;
  return t.endsSoon(dayDate(ledgerDate(v.keeper.validUntil, v.ledger, v.ledgerAt, v.pace)));
}

/** Less than this short of a full buy still counts as one (a dip buy spends one base unit less). */
const CENT = 100_000n;

/**
 * How many buys of the plan's full amount the camp's USDC lasts; a last
 * smaller buy of at least 1 USDC counts only when it is the only one.
 */
export function buysLeft(fuel: bigint, plan: Plan): bigint {
  const full = (fuel + CENT) / plan.amount;
  return full === 0n && fuel >= MIN_AMOUNT ? 1n : full;
}

/** `$19.20 lasts 9 more buys`, or null when there is no pass or not enough wood for a buy. */
export function woodLasts(v: Pick<CampView, "keeper" | "fuel">, t: T): string | null {
  if (v.keeper === null || v.keeper.state === "ended") return null;
  const n = buysLeft(v.fuel, v.keeper);
  if (n === 1n && v.fuel + CENT < v.keeper.amount) return t.lastsSmaller(usd(v.fuel));
  return n === 0n ? null : t.lasts(usd(v.fuel), Number(n));
}

/**
 * Whether a pass runs for less time than it first waits, as after a change
 * from a monthly to a daily plan: the owner is told what to expect.
 */
export function mostlyWaits(ledger: number, firstBuy: number, validUntil: number): boolean {
  return validUntil - firstBuy < firstBuy - ledger;
}

/** How far over the shown price cap the one read at the hold may be: 0.5%, in basis points. */
const CAP_SLACK_BPS = 50n;

/**
 * The price cap to sign after the hold. Never over the one on the sheet:
 * `fresh` when it is lower, the shown one while the price has risen by at
 * most half a percent (it is still 2.5% over that price). Null when the price
 * rose further: the new cap is shown and the owner holds again.
 */
export function capToSign(shown: bigint, fresh: bigint): bigint | null {
  if (fresh <= shown) return fresh;
  return (fresh - shown) * 10_000n <= shown * CAP_SLACK_BPS ? shown : null;
}

/** How far the first buy may move between the sheet's read and the signature: an hour of ledgers. */
const DATE_SLACK = LEDGERS_PER_DAY / 24;

/**
 * Whether what the sheet showed still holds when the owner signs: the keeper
 * has not bought since, the chain opens the pass no later than shown, and
 * the end still leaves room for the first buy.
 */
export function datesHold(
  now: { ledger: number; history: BuyHistory },
  wanted: { plan: Plan; validUntil: number },
  shown: { buys: number; first: number },
): boolean {
  const opens = firstPossibleBuy(now.history, wanted.plan.period, now.ledger);
  return (
    now.history.buys === shown.buys &&
    opens <= Math.max(shown.first, now.ledger) + DATE_SLACK &&
    endsAfterFirstBuy(wanted.validUntil, Math.max(opens, shown.first))
  );
}
