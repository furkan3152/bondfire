/**
 * A transaction that reached the ledger and failed, without the Stellar SDK
 * (so `@bondfire/core/entry` stays SDK-free). `Chain.send` throws it and
 * reads `footprintMiss` and `contractCodes` from the diagnostic events
 * (`isFootprintMiss` and `diagnosticCodes` in chain.ts).
 */
export class TransactionFailedError extends Error {
  /**
   * @param hash the transaction hash
   * @param footprintMiss true when the host stopped the transaction because
   *   it touched a ledger entry outside its footprint; false for every other
   *   failure, and when the RPC returned no diagnostic events
   * @param contractCodes the contract error codes in the diagnostic events,
   *   innermost first (e.g. the pool's 2006 when the price moved after the
   *   simulation); empty when there were none or no events were returned
   */
  constructor(
    readonly hash: string,
    readonly footprintMiss = false,
    readonly contractCodes: readonly number[] = [],
  ) {
    // Kept in this form: `KNOWN_OUTCOME` in packages/keeper/src/fee-payer/local.ts matches it.
    super(`transaction ${hash} ended FAILED`);
  }
}

/**
 * The RPC server named another address for the camp than the one its keys
 * give (`checkedCampAddress` in camp.ts). Nothing was shown or sent.
 */
export class CampAddressError extends Error {
  constructor() {
    super("The Stellar server gave a wrong camp address. Do not use it. Nothing was sent.");
  }
}

/**
 * Horizon still shows the entry account as it was before a transaction the
 * RPC server confirmed, after a bounded wait. The step that needed the
 * account did not start; steps before it may have landed.
 */
export class HorizonBehindError extends Error {
  constructor() {
    super("Stellar's Horizon server is behind. Try again in a minute.");
  }
}

/**
 * A classic transaction was sent and no answer came back (a timeout, a 5xx,
 * a dropped connection): it may or may not have landed. Never sent again.
 */
export class MaybeLandedError extends Error {
  constructor(
    readonly hash: string,
    options?: ErrorOptions,
  ) {
    super(`No answer for transaction ${hash}: it may or may not have landed.`, options);
  }
}

/**
 * Stellar refused a transaction because of its time bounds
 * (`tx_too_late` / `tx_too_early`): nothing was applied and no fee was
 * charged. The bounds come from the network's time and the device clock
 * (`Chain.timeBounds`); this still happens when the transaction waited too
 * long before it was sent, or when neither time could be read right.
 */
export class TransactionTimeError extends Error {
  /**
   * @param kind `late`: the upper time bound had passed; `early`: the lower bound was not reached
   * @param hash the transaction hash, when known
   * @param clockOff the device clock was more than a minute away from the
   *   network's time; only then does the message mention the clock
   */
  constructor(
    readonly kind: "late" | "early",
    readonly hash: string | null = null,
    readonly clockOff = false,
  ) {
    const what =
      kind === "late"
        ? "its time limit had passed (tx_too_late)"
        : "its start time was not reached (tx_too_early)";
    const next = clockOff
      ? "this device's clock differs from the network's; check it and try again."
      : "try again.";
    super(`Stellar refused the transaction: ${what}. Nothing was sent; ${next}`);
  }
}
