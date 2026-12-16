/**
 * Integer amounts of the entry wallet (SPEC conventions): every amount is a
 * bigint in base units with 7 decimals (XLM, USDC and USTRY alike). No
 * floats on any money path.
 */

/** One whole token in base units (7 decimals). */
export const UNIT = 10_000_000n;

/** Parses a 7-decimal string such as Horizon's `"12.3456789"` into base units. */
export function toUnits(decimal: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(decimal.trim());
  if (!m) throw new Error(`not a 7-decimal amount: ${decimal}`);
  const whole = m[1] ?? "0";
  const fraction = (m[2] ?? "").padEnd(7, "0");
  return BigInt(whole) * UNIT + BigInt(fraction);
}

/** Formats base units as the 7-decimal string the Stellar SDK expects. */
export function toDecimal(units: bigint): string {
  if (units < 0n) throw new Error("negative amount");
  const s = units.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7)}`;
}

/** `value * percent / 100`, rounded down (a minimum never rounds up past the quote). */
export function percentOf(value: bigint, percent: bigint): bigint {
  if (value < 0n || percent < 0n) throw new Error("negative amount");
  return (value * percent) / 100n;
}

/** `ceil(a / b)` for non-negative `a` and positive `b`. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  if (a < 0n || b <= 0n) throw new Error("ceilDiv needs a >= 0 and b > 0");
  return (a + b - 1n) / b;
}

export const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);
export const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);
