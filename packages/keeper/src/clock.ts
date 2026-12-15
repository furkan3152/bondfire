/**
 * The keeper's clock, from chain data only (SPEC 3.7, step 3).
 *
 * `waiting = now - max(T_fuel, T_allow)`: how long a buy of at least
 * `MIN_BUY` has been both funded and allowed. A term that cannot be found
 * counts as older than `DEADLINE`, so a camp is never starved by missing
 * history; the decision log is never a clock.
 */
import { MIN_BUY } from "./constants.ts";

export interface SpendingEntry {
  amount: bigint;
  ledger: number;
}

export interface Spending {
  limit: bigint;
  periodLedgers: number;
  history: SpendingEntry[];
}

/** What the OpenZeppelin spending-limit policy allows at `ledger`. */
export function remainingAt(s: Spending, ledger: number): bigint {
  const cutoff = ledger - s.periodLedgers;
  let spent = 0n;
  for (const e of s.history) {
    if (e.ledger > cutoff && e.ledger <= ledger) spent += e.amount;
  }
  const left = s.limit - spent;
  return left > 0n ? left : 0n;
}

/**
 * `T_allow`: the ledger at which the remaining allowance last rose to at
 * least `MIN_BUY`, replayed from the policy history. `null` means "the start
 * of time" (it never fell below since the history begins).
 */
export function allowanceSince(s: Spending, current: number): number | null {
  if (remainingAt(s, current) < MIN_BUY) return null;
  // The allowance only changes where an entry starts or leaves the window.
  const points = new Set<number>();
  for (const e of s.history) {
    points.add(e.ledger);
    points.add(e.ledger + s.periodLedgers);
  }
  const sorted = [...points].filter((p) => p <= current).sort((a, b) => a - b);
  let last: number | null = null;
  let wasBelow = false;
  for (const p of sorted) {
    const below = remainingAt(s, p) < MIN_BUY;
    if (wasBelow && !below) last = p;
    wasBelow = below;
  }
  return last;
}

export interface Transfer {
  amount: bigint;
  ledger: number;
}

/**
 * `T_fuel`: the ledger since which at least `MIN_BUY` of USDC has been in the
 * camp. `transfersIn` are the USDC transfers into the camp after
 * `lastBuyLedger` (or within event retention when it never bought), oldest
 * first. `null` means older than anything the chain still reports.
 */
export function fuelSince(
  fuel: bigint,
  lastBuyLedger: number,
  transfersIn: Transfer[],
): number | null {
  const arrived = transfersIn.reduce((n, t) => n + t.amount, 0n);
  const leftover = fuel - arrived;
  if (leftover >= MIN_BUY) {
    // Enough was already there before these transfers.
    return lastBuyLedger > 0 ? lastBuyLedger : null;
  }
  // Fuel reached MIN_BUY with the transfer that crossed the line.
  let held = leftover > 0n ? leftover : 0n;
  for (const t of transfersIn) {
    held += t.amount;
    if (held >= MIN_BUY) return t.ledger;
  }
  return transfersIn[0]?.ledger ?? (lastBuyLedger > 0 ? lastBuyLedger : null);
}

/**
 * Seconds the camp has been waiting. `closeTime` gives a ledger's close
 * time in unix seconds, or `null` when the RPC no longer has it; an unknown
 * time counts as older than any deadline (`Infinity`).
 */
export function waitingSeconds(
  now: number,
  tFuel: number | null,
  tAllow: number | null,
  closeTime: (ledger: number) => number | null,
): number {
  const times: number[] = [];
  for (const ledger of [tFuel, tAllow]) {
    if (ledger === null) continue;
    const t = closeTime(ledger);
    if (t !== null) times.push(t);
  }
  if (times.length === 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, now - Math.max(...times));
}
