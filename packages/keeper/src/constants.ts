/**
 * Keeper constants (SPEC, conventions and section 3.7). Amounts are USDC
 * base units (7 decimals); times are seconds.
 */
import { LEDGER_SECONDS } from "@bondfire/core/entry";

export const UNIT = 10_000_000n;
/** Smallest buy: 1 USDC. */
export const MIN_BUY = UNIT;
/** Below this cap the rule buys at once; the model is not asked. */
export const MODEL_MIN_CAP = 5n * UNIT;
/** After a model failure the rule waits this long before it buys, or less in a daily plan ({@link graceOf}). */
export const GRACE = 24 * 3600;
/** A regular buy never waits for the model longer than this, or less in a daily plan ({@link deadlineOf}). */
export const DEADLINE = 72 * 3600;
/**
 * At most a seventh of the plan's period, so a daily plan waits about three
 * and a half hours and not the whole day; a week gives {@link GRACE}.
 */
export const graceOf = (period: number): number =>
  Math.min(GRACE, Math.floor((period * LEDGER_SECONDS) / 7));
/** At most three sevenths of the plan's period; a week gives {@link DEADLINE}. */
export const deadlineOf = (period: number): number =>
  Math.min(DEADLINE, Math.floor((period * LEDGER_SECONDS * 3) / 7));
/** A dip buy costs at least this much (0.25%) less than the bond's value, pool fee included, in basis points. */
export const DIP_BPS = 25n;
/** Model calls per camp per period of its plan. */
export const MAX_MODEL_CALLS = 8;
/** On mainnet nothing is bought against a NAV older than this (shared with the entry wallet). */
export { NAV_MAX_AGE } from "@bondfire/core/entry";
/** On mainnet a buy pays at most the NAV plus this (1%), in basis points; a normal quote is about 0.2% over it. */
export const NAV_PREMIUM_BPS = 100n;
/** Swap guard error `SwapInLedger`: the camp already bought in this ledger. */
export const SWAP_IN_LEDGER = 5214;
/** `out_min` is at least the quote less this (0.5%), in basis points. */
export const QUOTE_SLIPPAGE_BPS = 50n;
/**
 * The model when neither `KEEPER_MODEL` nor `keeper.model` in
 * `config/<network>.json` names one; one model only (SPEC 3.7).
 */
export const DEFAULT_MODEL = "claude-haiku-5-5";
/** Tool rounds per decision. */
export const MAX_TOOL_ROUNDS = 4;
/** Tool calls answered per round; there are four tools. */
export const MAX_TOOL_CALLS_PER_ROUND = 4;
/** Planning value until the first measured call (SPEC 3.7). */
export const MODEL_TIMEOUT_MS = 30_000;
