/**
 * A classic transaction that Stellar refused, with its result codes. Only
 * a refusal on price leaves the money where it was for certain; any other
 * failure (a timeout, a 5xx) may still have landed and is never treated as
 * "nothing happened".
 */

/** Horizon's `extras.result_codes`. */
export interface ResultCodes {
  transaction?: string;
  operations?: string[];
}

/** Stellar refused the transaction; `codes` says why. */
export class StellarRefusal extends Error {
  constructor(
    readonly codes: ResultCodes,
    options?: ErrorOptions,
  ) {
    super(`Stellar refused the transaction: ${JSON.stringify(codes)}.`, options);
  }
}

/** Operation codes that mean the path could not deliver the minimum: nothing moved. */
export const PRICE_REFUSALS: readonly string[] = [
  "op_under_dest_min",
  "op_too_few_offers",
  "op_over_source_max",
];

/** Whether an error is a refusal on price only (every failed operation names the price). */
export function isPriceRefusal(error: unknown): boolean {
  if (!(error instanceof StellarRefusal)) return false;
  const ops = (error.codes.operations ?? []).filter((c) => c !== "op_success");
  return ops.length > 0 && ops.every((c) => PRICE_REFUSALS.includes(c));
}
