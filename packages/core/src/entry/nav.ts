/**
 * NAV freshness (SPEC decision 20, threat row 29): a RedStone reading that
 * is older than `NAV_MAX_AGE`, zero, negative or ahead of the clock counts
 * as unavailable. The entry wallet then values the camp at
 * max(pool quote, last good NAV) and runs no sale without a tap; only a
 * fresh reading becomes the last good NAV.
 */

/**
 * A reading older than this, in seconds (36 h), is unavailable. The mainnet
 * feed updates every 12 hours, weekends included (its `resolution()` is
 * 43,200 s and its `prices()` showed one update every 12 h from Fri 18 to
 * Mon 21 Dec 2026), so this is three missed updates, not a weekend or a
 * market holiday.
 */
export const NAV_MAX_AGE = 129_600;

/** The fields of a NAV reading this module reads. */
export interface NavReading {
  /** USDC per USTRY, 7 decimals. */
  nav7: bigint;
  /** Unix seconds of the feed update. */
  timestamp: number;
}

/** The NAV when the reading is fresh at `nowSeconds`; null when it counts as unavailable. */
export function freshNav(reading: NavReading, nowSeconds: number): bigint | null {
  if (reading.nav7 <= 0n) return null;
  if (!Number.isFinite(reading.timestamp) || reading.timestamp > nowSeconds) return null;
  if (nowSeconds - reading.timestamp > NAV_MAX_AGE) return null;
  return reading.nav7;
}
