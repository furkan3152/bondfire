/**
 * Ledger counts and dates. A ledger closes about every 5 seconds on both
 * networks: the last 17,280 ledgers took 24 h 0 min 0 s on testnet (to
 * ledger 6,362,616) and 24 h 0 min 12 s on mainnet (to ledger 66,109,071),
 * by Horizon `closed_at`, read 21 Dec 2026. The vault's own
 * constants use the same pace (`PERIOD` 120,960 ledgers = 7 days,
 * `MAX_GRANT` 535,680 = 31 days), and so does the keeper.
 *
 * A duration turned into a ledger count, or a ledger into a date, goes
 * through these helpers, so that a date shown on a sign sheet is the date
 * the chain enforces (within minutes over a month).
 */

/** Seconds per ledger, as the contracts count them. */
export const LEDGER_SECONDS = 5;

/** Ledgers in one day at {@link LEDGER_SECONDS}: 17,280. */
export const LEDGERS_PER_DAY = (24 * 60 * 60) / LEDGER_SECONDS;

/** Days a keeper's pass runs when the owner signs it (well under the vault's 31-day `MAX_GRANT`). */
export const PASS_DAYS = 28;

/** Ledgers covering `seconds`, rounded down (a pass never runs longer than it says). */
export function ledgersFor(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("not a duration");
  return Math.floor(seconds / LEDGER_SECONDS);
}

/** The `valid_until` ledger of a pass of `days` signed at `latestLedger`. */
export function passValidUntil(latestLedger: number, days = PASS_DAYS): number {
  return latestLedger + days * LEDGERS_PER_DAY;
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
 * {@link LEDGER_SECONDS} when the span is too short or the reading is off
 * by more than a fifth (a stale or wrong answer never moves a date by days).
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
  if (!Number.isFinite(pace) || pace < LEDGER_SECONDS * 0.8 || pace > LEDGER_SECONDS * 1.2) {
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
