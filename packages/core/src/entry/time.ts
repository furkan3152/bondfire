/**
 * Ledger counts and dates. A ledger closes about every 5 seconds on both
 * networks: the last 17,280 ledgers took 24 h 0 min 0 s on testnet (to
 * ledger 6,362,616) and 24 h 0 min 12 s on mainnet (to ledger 66,109,071),
 * by Horizon `closed_at`, read 21 Dec 2026. The vault's own
 * constants use the same pace (`PERIOD_WEEK` 120,960 ledgers = 7 days,
 * `MAX_GRANT` 535,680 = 31 days), and so does the keeper.
 *
 * A duration turned into a ledger count, or a ledger into a date, goes
 * through these helpers, so that a date shown on a sign sheet is the date
 * the chain enforces (within minutes over a month).
 */

import { MAX_GRANT } from "./plan.ts";

/** Seconds per ledger, as the contracts count them. */
export const LEDGER_SECONDS = 5;

/** Ledgers in one day at {@link LEDGER_SECONDS}: 17,280. */
export const LEDGERS_PER_DAY = (24 * 60 * 60) / LEDGER_SECONDS;

/** Days a keeper's pass runs unless the owner chooses another end (under the vault's 31-day `MAX_GRANT`). */
export const PASS_DAYS = 28;

/**
 * Ledgers left under `MAX_GRANT` (about 5 minutes), so that the longest pass
 * is not refused by a server that is a few ledgers behind.
 */
const GRANT_MARGIN = 60;

/** Ledgers covering `seconds`, rounded down (a pass never runs longer than it says). */
export function ledgersFor(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("not a duration");
  return Math.floor(seconds / LEDGER_SECONDS);
}

/** The `valid_until` ledger of a pass of `days` signed at `latestLedger`. */
export function passValidUntil(latestLedger: number, days = PASS_DAYS): number {
  return latestLedger + Math.min(days * LEDGERS_PER_DAY, MAX_GRANT - GRANT_MARGIN);
}

/** An hour of ledgers: how far two ends may differ and still be the same choice, made a little later. */
const SAME_END = LEDGERS_PER_DAY / 24;

/**
 * Whether two `valid_until` ledgers are the same chosen end. A retry computes
 * the end again from a later ledger, so it moves by minutes; another end date
 * is days away.
 */
export function samePassEnd(a: number, b: number): boolean {
  return Math.abs(a - b) <= SAME_END;
}

/**
 * When `target` closes, in Unix milliseconds: the reference ledger's close
 * time plus the gap at `secondsPerLedger` (the measured pace when known).
 * @param reference a ledger whose close time is known, usually the latest
 * @param referenceClosedMs that ledger's close time, Unix milliseconds
 */
export function ledgerDate(
  target: number,
  reference: number,
  referenceClosedMs: number,
  secondsPerLedger = LEDGER_SECONDS,
): number {
  return referenceClosedMs + (target - reference) * secondsPerLedger * 1000;
}

/**
 * The pace of recent ledgers in seconds per ledger, from two close times;
 * {@link LEDGER_SECONDS} when the span is too short or the reading is not
 * between 1 and 10 s (a wrong answer). The periods and end dates are ledger
 * counts, so a network that closes ledgers faster really brings them nearer.
 */
export function measuredPace(
  fromLedger: number,
  fromClosedMs: number,
  toLedger: number,
  toClosedMs: number,
): number {
  const ledgers = toLedger - fromLedger;
  if (ledgers < 100) return LEDGER_SECONDS;
  const pace = (toClosedMs - fromClosedMs) / 1000 / ledgers;
  if (!Number.isFinite(pace) || pace < 1 || pace > 10) {
    return LEDGER_SECONDS;
  }
  return pace;
}

/** Whether a keeper's pass lets the keeper buy at `ledger`. */
export type PassState =
  /** The swap guard's `not_before` has not been reached: the pass is signed but not in force yet. */
  | "notYet"
  | "inForce"
  /** `valid_until` has passed: the keeper can no longer buy. */
  | "ended";

/**
 * The state of a pass at `ledger`. The vault refuses a buy at or after
 * `valid_until`, and the swap guard before `not_before` (null when unknown).
 */
export function passState(
  pass: { validUntil: number; notBefore: number | null },
  ledger: number,
): PassState {
  if (pass.validUntil <= ledger) return "ended";
  if (pass.notBefore !== null && pass.notBefore > ledger) return "notYet";
  return "inForce";
}
