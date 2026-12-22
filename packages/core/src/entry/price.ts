/**
 * The second opinion on a price. A conversion between XLM and USDC takes its
 * quote, its minimum and its route from Horizon alone, so a wrong or lying
 * Horizon could give the entry wallet's money away. On mainnet the quote is
 * compared with RedStone's XLM price, read through the RPC server
 * (`readMainnetXlm` in nav.ts); without that price, or too far from it,
 * nothing is converted.
 */
import type { NavReading } from "./nav.ts";
import { UNIT, minBig, percentOf } from "./units.ts";

/**
 * An XLM price older than this, in seconds (1 h), is not used. The feed
 * writes it on a small move and at least about every 10 minutes (12 updates
 * read from its `prices()` on 22 Dec 2026).
 */
export const XLM_PRICE_MAX_AGE = 3_600;
/** Seconds a price may be ahead of this side's clock. */
const CLOCK_SLACK = 60;
/** The most a quote may differ from the second source, in percent of it. */
export const XLM_PRICE_TOLERANCE_PERCENT = 3n;

/** The XLM price could not be confirmed by the second source. Nothing was converted or sent. */
export class XlmPriceError extends Error {
  constructor(readonly reason: "unavailable" | "differs") {
    super(
      reason === "unavailable"
        ? "The XLM price can't be checked with a second source right now. Nothing was converted or sent."
        : "Two sources disagree on the XLM price. Nothing was converted or sent.",
    );
  }
}

/** The price of a reading that is fresh at `nowSeconds`; null when it is not usable. */
export function freshXlmPrice(reading: NavReading, nowSeconds: number): bigint | null {
  const age = nowSeconds - reading.timestamp;
  if (reading.nav7 <= 0n || !(age >= -CLOCK_SLACK && age <= XLM_PRICE_MAX_AGE)) return null;
  return reading.nav7;
}

/**
 * Throws {@link XlmPriceError} unless a quote of `xlm` against `usdc` is
 * within {@link XLM_PRICE_TOLERANCE_PERCENT} of `price` (USDC per XLM, 7
 * decimals), either way.
 */
export function checkXlmQuote(xlm: bigint, usdc: bigint, price: bigint | null): void {
  if (price === null) throw new XlmPriceError("unavailable");
  const expected = xlm * price;
  const off = usdc * UNIT - expected;
  if ((off < 0n ? -off : off) * 100n > expected * XLM_PRICE_TOLERANCE_PERCENT) {
    throw new XlmPriceError("differs");
  }
}

/** The pass's price ceiling is this percent of the price it is taken from. */
const CEILING_PERCENT = 103n;
/** The owner is told when the pool is further than this from the NAV, in percent of the NAV. */
export const POOL_OFF_PERCENT = 2n;

/** The price ceiling the app proposes for a keeper's pass. */
export interface PassCeiling {
  ceiling: bigint;
  /** What the owner should know about it: the pool is far from the NAV, or no NAV to compare with. */
  warn: "poolOff" | "noNav" | null;
}

/**
 * The lower of the pool's spot price and the NAV, plus 3%, so a pool that is
 * pushed up when the owner signs does not leave a loose pass behind. Always
 * under the vault's spot x 1.05 bound.
 * @param nav a fresh NAV; null when it is unavailable
 */
export function passCeiling(spot: bigint, nav: bigint | null): PassCeiling {
  if (nav === null) return { ceiling: percentOf(spot, CEILING_PERCENT), warn: "noNav" };
  const off = spot > nav ? spot - nav : nav - spot;
  return {
    ceiling: percentOf(minBig(spot, nav), CEILING_PERCENT),
    warn: off * 100n > nav * POOL_OFF_PERCENT ? "poolOff" : null,
  };
}
