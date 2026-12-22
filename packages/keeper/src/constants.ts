/**
 * Keeper constants (SPEC, conventions and section 3.7). Amounts are USDC
 * base units (7 decimals); times are seconds.
 */
export const UNIT = 10_000_000n;
/** Smallest buy: 1 USDC. */
export const MIN_BUY = UNIT;
/** Below this cap the rule buys at once; the model is not asked. */
export const MODEL_MIN_CAP = 5n * UNIT;
/** The spending-limit window, in ledgers (vault `PERIOD`). */
export const PERIOD = 120_960;
/** After a model failure the rule waits this long before it buys. */
export const GRACE = 24 * 3600;
/** Fuel never waits longer than this. */
export const DEADLINE = 72 * 3600;
/** Model calls per camp per spending window. */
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
