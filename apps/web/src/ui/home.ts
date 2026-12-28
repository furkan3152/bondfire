/**
 * The home screen's rules without React or the Stellar SDK: the camp value,
 * the next buy's plate, the wait between automatic steps, and the
 * recovery file's checks. Loaded with the first paint.
 */
import { MIN_AMOUNT, capRoom, ledgerDate, nextRegularBuy } from "@bondfire/core/entry";

import type { CampView } from "../chain/constants.ts";
import { DEPLOYMENT, NETWORK } from "../env.ts";
import { dayDate } from "./common.tsx";
import type { T } from "./strings.ts";

/**
 * The recovery file: the words, the network and the factory, and
 * the camp's entry address (public) so two files can be told apart.
 */
export interface RecoveryFile {
  app: "bondfire";
  v: 1;
  network: string;
  factory: string;
  entry?: string;
  words: string[];
}

/** Whether a parsed file has the recovery file's shape for this network and deployment. */
export function recoveryFileProblem(
  raw: Partial<Record<keyof RecoveryFile, unknown>>,
): "notAKey" | "otherNetwork" | "otherDeployment" | "damaged" | null {
  if (raw.app !== "bondfire") return "notAKey";
  if (raw.network !== NETWORK) {
    return raw.network === "testnet" || raw.network === "mainnet" ? "otherNetwork" : "notAKey";
  }
  if (raw.factory !== undefined && raw.factory !== DEPLOYMENT.contracts.factory) {
    return "otherDeployment";
  }
  if (
    raw.v !== 1 ||
    !Array.isArray(raw.words) ||
    raw.words.length !== 24 ||
    !raw.words.every((w) => typeof w === "string")
  ) {
    return "damaged";
  }
  return null;
}

/**
 * Runs `task` unless `running` is set, and sets it meanwhile: opening a key
 * file and the automatic steps share one key worker. False when it did not run.
 */
export async function alone(
  running: { current: boolean },
  task: () => Promise<void>,
): Promise<boolean> {
  if (running.current) return false;
  running.current = true;
  try {
    await task();
    return true;
  } finally {
    running.current = false;
  }
}

/** Wait before the next automatic step after `failures` failures in a row: 15 s, doubling, at most 5 min. */
export function autoBackoff(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(15_000 * 2 ** (failures - 1), 300_000);
}

/**
 * Camp value: USTRY at the RedStone NAV plus USDC fuel; null when NAV is
 * unavailable and the camp holds bonds (USDC alone needs no NAV).
 */
export function campValue(v: Pick<CampView, "nav" | "bonds" | "fuel">): bigint | null {
  if (v.bonds === 0n) return v.fuel;
  if (!v.nav) return null;
  return (v.bonds * v.nav.nav7) / 10_000_000n + v.fuel;
}

/**
 * Whether the account is full of bonds: what may still go in under `limit`
 * would not pay for one more buy, so the app asks for no money. Without the
 * NAV the pool's price stands in, as it does when the app fills the account.
 */
export function accountFull(
  v: Pick<CampView, "nav" | "poolPrice" | "bonds" | "fuel">,
  limit: bigint,
): boolean {
  const price = v.nav?.nav7 ?? v.poolPrice;
  if (v.bonds === 0n || price === null) return false;
  return v.fuel + capRoom(limit, (v.bonds * price) / 10_000_000n + v.fuel) < MIN_AMOUNT;
}

/**
 * The next buy's plate, from values the chain or the service report:
 * `add wood` when the camp holds too little USDC for any buy, whatever else
 * is true of the pass (`coming`: the app is moving money in, so nothing is
 * asked for; `full`: no more buys fit, {@link accountFull}), `next buy` with
 * the day of the next regular buy when this period's are made (core `nextRegularBuy`), and, when the pass ends before that day, that it
 * needs a renewal first; otherwise, while the service's keeper run is going,
 * that it is running (a run over every camp takes minutes, so the countdown
 * restarts long before this camp's turn; nothing is announced while the
 * service says it is not buying), else the minutes to its next run when it
 * says (a run, not a promised buy: the run may still skip the camp), else
 * no number.
 */
export function nextBuy(
  v: Pick<CampView, "keeper" | "fuel" | "planBuys" | "ledger" | "ledgerAt" | "pace">,
  t: T,
  nextRun: number | null,
  running = false,
  paused = false,
  coming = false,
  full = false,
): string {
  const day = (ledger: number) => dayDate(ledgerDate(ledger, v.ledger, v.ledgerAt, v.pace));
  if (!v.keeper) return `${t.nextBuy} · ${t.noPass}`;
  if (v.keeper.state === "ended") return `${t.nextBuy} · ${t.passEndedShort}`;
  const starts = v.keeper.state === "notYet" ? v.keeper.notBefore : null;
  if (v.fuel < MIN_AMOUNT) {
    if (full) return `${t.nextBuy} · ${t.accountFull}`;
    if (coming && starts === null) return `${t.nextBuy} · ${t.moneyLands}`;
    return `${t.nextBuy} · ${starts === null ? t.needWood : t.needWoodBefore(day(starts))}`;
  }
  if (starts !== null) return `${t.nextBuy} · ${t.passStartsShort(day(starts))}`;
  const next = nextRegularBuy(v.keeper, v.planBuys, v.ledger);
  if (next.ledger > v.ledger) {
    const late = next.ledger >= v.keeper.validUntil;
    const when = day(next.ledger);
    return `${t.nextBuy} · ${late ? t.afterRenewal(when) : next.dip ? t.orOnDip(when) : when}`;
  }
  if (paused) return `${t.nextBuy} · ${t.keeperPausedShort}`;
  if (running) return t.keeperRunningNow;
  if (nextRun !== null && nextRun > Date.now()) {
    return `${t.nextRun} · ${String(Math.ceil((nextRun - Date.now()) / 60_000))} min`;
  }
  return `${t.nextBuy} · ${t.onNextRun}`;
}

/** The smallest arrival announced as a gift: one cent of USDC. */
export const GIFT_MIN = 100_000n;

/**
 * Whether USDC that arrived in camp is a gift to announce: at least a cent,
 * and not within a minute of a move this device made.
 */
export function giftArrived(fuelBefore: bigint, fuelNow: bigint, msSinceOwnMove: number): boolean {
  return fuelNow - fuelBefore >= GIFT_MIN && msSinceOwnMove > 60_000;
}

/**
 * Whether the entry wallet holds anything a send to an exchange could move:
 * any USDC or bonds, or XLM above what it keeps (its reserve and fee float).
 * `keeps` is the app's `ENTRY_KEEPS`.
 */
export function entryHasSpare(
  entry: Pick<CampView["entry"], "xlm" | "usdc" | "ustry">,
  keeps: bigint,
): boolean {
  return (entry.usdc ?? 0n) > 0n || (entry.ustry ?? 0n) > 0n || entry.xlm > keeps;
}

/** Less than a cent: not worth an owner signature (one of 1,024). */
export const DUST = 100_000n;

/**
 * USDC a take-out left in the entry wallet of an empty camp, or null. The camp
 * then reads $0.00, so the app has to say where the money is. Without the hold
 * the money is on its way in, not out.
 */
export function takenOut(
  view: Pick<CampView, "campExists" | "bonds" | "fuel" | "held"> & {
    entry: Pick<CampView["entry"], "usdc">;
  },
): bigint | null {
  const usdc = view.entry.usdc ?? 0n;
  const empty = view.campExists && view.held && view.bonds < DUST && view.fuel < DUST;
  return empty && usdc >= DUST ? usdc : null;
}

/**
 * What `Add wood` says about the XLM sent. Before the camp exists: the first
 * `minimum` XLM's split, then what the XLM above it becomes (on testnet the
 * one conversion of at most `carry`; on mainnet up to the camp limit). Once
 * the camp exists, only what a new deposit does. Amounts are already formatted.
 */
export function woodLines(
  t: T,
  a: { testnet: boolean; campExists: boolean; minimum: string; keeps: string; carry: string },
): string[] {
  if (a.campExists) return [a.testnet ? t.laterXlmTest : t.laterXlm(a.carry)];
  return [
    t.sendAtLeast(a.minimum),
    a.testnet ? `${t.firstXlm(a.minimum, a.keeps)} ${t.testFees}` : t.firstXlm(a.minimum, a.keeps),
    a.testnet ? t.aboveFirstTest(a.minimum, a.carry) : t.aboveFirst(a.carry),
  ];
}
