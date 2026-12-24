/**
 * Convert and sweep, as pure planning steps:
 *
 * 1. A classic `PathPaymentStrictSend` XLM -> USDC to the entry account
 *    itself, with `destMin` = the fresh strict-send quote less 1%, for only
 *    enough XLM to fill the room under the camp cap (and on testnet at most
 *    25 USDC per run). The rest stays as XLM.
 * 2. A Soroban `USDC.transfer(entry, camp, min(entry USDC, cap - camp value))`.
 *
 * The camp value is conservative: USTRY at the NAV, or at
 * max(pool quote, last good NAV) when NAV is unavailable; an unknown value
 * is never taken as 0, and then nothing runs. Nothing runs while the exit
 * hold is on, before the backup check (`lms_next_leaf() > 1`), or to a
 * destination that the factory does not confirm as the seed's own camp.
 */
import type { EntryNetwork } from "./funding.ts";
import { SWEEP_FEE } from "./reserve.ts";
import { UNIT, maxBig, minBig, percentOf } from "./units.ts";

/**
 * The most the app moves into a camp: 25 USD on mainnet, where the
 * contracts are new and not audited, and 100 on testnet. The app enforces
 * it, not the contracts.
 */
export const CAMP_CAP: Record<EntryNetwork, bigint> = {
  mainnet: 25n * UNIT,
  testnet: 100n * UNIT,
};
/** Practice camps: at most 25 USDC is converted per run on testnet. */
export const TESTNET_CONVERT_MAX = 25n * UNIT;
/** The conversion's `destMin` is the quote less 1%. */
export const CONVERT_MIN_PERCENT = 99n;

/**
 * Less room than this under the cap, 0.10 USDC, counts as none: filling the
 * last units is not worth its fee, and a quote for them is mostly rounding,
 * so the second source could not confirm it (a mainnet account 0.0000015
 * USDC under the cap, 24 Dec 2026).
 */
export const ROOM_MIN = UNIT / 10n;

/** `destMin` of a strict-send conversion: the quote less 1%, rounded down. */
export function destMinFromQuote(quote: bigint): bigint {
  return percentOf(quote, CONVERT_MIN_PERCENT);
}

/** What the camp holds, for its value. */
export interface CampHoldings {
  /** USTRY in the camp, base units. */
  bonds: bigint;
  /** USDC fuel in the camp, base units. */
  fuel: bigint;
  /** NAV, USDC per USTRY (7 decimals), when the feed is fresh; else null. */
  nav: bigint | null;
  /** Pool quote for selling all `bonds` to USDC, base units; null if unknown. */
  poolQuote: bigint | null;
  /** Last good NAV seen (7 decimals), or null. */
  lastGoodNav: bigint | null;
}

/**
 * The camp value for the cap: USTRY at NAV, or at the higher of the pool
 * quote and the last good NAV when NAV is unavailable. Null when no value
 * is known (never 0).
 */
export function conservativeCampValue(h: CampHoldings): bigint | null {
  if (h.bonds === 0n) return h.fuel;
  if (h.nav !== null) return (h.bonds * h.nav) / UNIT + h.fuel;
  const atLastNav = h.lastGoodNav === null ? null : (h.bonds * h.lastGoodNav) / UNIT;
  const candidates = [h.poolQuote, atLastNav].filter((x): x is bigint => x !== null);
  if (candidates.length === 0) return null;
  return candidates.reduce(maxBig) + h.fuel;
}

/** Room under the camp cap: 0 when less than {@link ROOM_MIN} is left. */
export function capRoom(cap: bigint, campValue: bigint, waiting = 0n): bigint {
  const room = cap - campValue - waiting;
  return room < ROOM_MIN ? 0n : room;
}

/** Why a sweep step does nothing. */
export type SweepSkip =
  "held" | "backupCheck" | "notOwnCamp" | "valueUnknown" | "overCap" | "nothingToMove" | "feeFloat";

export interface SweepInputs {
  network: EntryNetwork;
  cap: bigint;
  /** Exit hold (from {@link exitHoldActive}); an explicit `Move into camp` passes false. */
  held: boolean;
  /** On-chain `lms_next_leaf()` of the camp. */
  nextLeaf: number;
  /** The camp is the seed's own predicted address and `factory.is_vault` confirmed it. */
  ownCamp: boolean;
  campValue: bigint | null;
  /** Circle USDC already waiting in the entry wallet. */
  entryUsdc: bigint;
  /** XLM that may be converted ({@link spendableXlm} with the fee allowance). */
  spendableXlm: bigint;
}

/** Checks shared by both steps; null when the steps may run. */
export function sweepBlocked(i: SweepInputs): SweepSkip | null {
  if (i.held) return "held";
  if (i.nextLeaf <= 1) return "backupCheck";
  if (!i.ownCamp) return "notOwnCamp";
  if (i.campValue === null) return "valueUnknown";
  return null;
}

/** USDC the conversion should produce: the room left after what already waits. */
export function conversionTarget(i: SweepInputs): bigint | SweepSkip {
  const blocked = sweepBlocked(i);
  if (blocked !== null) return blocked;
  const room = capRoom(i.cap, i.campValue ?? 0n, i.entryUsdc);
  const target = i.network === "testnet" ? minBig(room, TESTNET_CONVERT_MAX) : room;
  if (target === 0n) return i.entryUsdc > 0n ? "nothingToMove" : "overCap";
  // XLM worth less than the fee of carrying it stays where it is.
  if (i.spendableXlm < SWEEP_FEE[i.network]) return "nothingToMove";
  return target;
}

/** A strict-send conversion of XLM to USDC, to the entry account itself. */
export interface ConversionPlan {
  sendXlm: bigint;
  destMin: bigint;
}

/**
 * XLM to convert: what a strict-receive quote needs for the target USDC,
 * never more than the spendable XLM.
 */
export function conversionSend(spendable: bigint, xlmForTarget: bigint): bigint {
  return maxBig(minBig(spendable, xlmForTarget), 0n);
}

/**
 * The conversion of `sendXlm`, with `destMin` from the fresh strict-send
 * quote for exactly that amount. Null when nothing would arrive.
 */
export function planConversion(sendXlm: bigint, quotedUsdc: bigint): ConversionPlan | null {
  if (sendXlm <= 0n || quotedUsdc <= 0n) return null;
  const destMin = destMinFromQuote(quotedUsdc);
  if (destMin <= 0n) return null;
  return { sendXlm, destMin };
}

/** The sweep: only pinned Circle USDC, only to the seed's own camp, only the room under the cap. */
export interface SweepPlan {
  asset: "usdc";
  amount: bigint;
}

export function planSweep(
  i: SweepInputs,
  availableForFees: bigint,
  fee: bigint,
): SweepPlan | SweepSkip {
  const blocked = sweepBlocked(i);
  if (blocked !== null) return blocked;
  if (i.entryUsdc === 0n) return "nothingToMove";
  const room = capRoom(i.cap, i.campValue ?? 0n);
  if (room === 0n) return "overCap";
  if (availableForFees < fee) return "feeFloat";
  return { asset: "usdc", amount: minBig(i.entryUsdc, room) };
}

/**
 * The explicit `Move $X into camp`: moves at most the $X the
 * button showed, with no conversion before it, so XLM taken out of the camp
 * is never re-converted.
 */
export function planConfirmedSweep(
  i: SweepInputs,
  confirmed: bigint,
  availableForFees: bigint,
  fee: bigint,
): SweepPlan | SweepSkip {
  if (confirmed <= 0n) return "nothingToMove";
  const plan = planSweep(i, availableForFees, fee);
  if (typeof plan === "string") return plan;
  return { asset: "usdc", amount: minBig(plan.amount, confirmed) };
}

/** The entry balances of a sweep attempt that moved nothing. */
export interface SweepAttempt {
  xlm: bigint;
  usdc: bigint;
}

/**
 * Whether the app should try convert-and-sweep now: the camp exists, the
 * backup check passed, nothing is held, something waits above the funding
 * minimum, and the balances changed since the last attempt that moved
 * nothing (so an over-cap or route-less wallet is not retried every poll).
 */
export function sweepWorthTrying(
  s: {
    campExists: boolean;
    nextLeaf: number;
    held: boolean;
    entryXlm: bigint;
    entryUsdc: bigint;
    fundingMinimum: bigint;
  },
  lastNoop: SweepAttempt | null,
): boolean {
  if (!s.campExists || s.nextLeaf <= 1 || s.held) return false;
  if (s.entryUsdc === 0n && s.entryXlm <= s.fundingMinimum) return false;
  return lastNoop === null || lastNoop.xlm !== s.entryXlm || lastNoop.usdc !== s.entryUsdc;
}
