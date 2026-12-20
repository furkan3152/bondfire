/**
 * A transaction that reached the ledger and failed, without the Stellar SDK
 * (so `@bondfire/core/entry` stays SDK-free). `Chain.send` throws it and
 * decides `footprintMiss` from the diagnostic events (`isFootprintMiss` in
 * chain.ts).
 */
export class TransactionFailedError extends Error {
  /**
   * @param hash the transaction hash
   * @param footprintMiss true when the host stopped the transaction because
   *   it touched a ledger entry outside its footprint; false for every other
   *   failure, and when the RPC returned no diagnostic events
   */
  constructor(
    readonly hash: string,
    readonly footprintMiss = false,
  ) {
    // Kept in this form: `KNOWN_OUTCOME` in packages/keeper/src/fee-payer/local.ts matches it.
    super(`transaction ${hash} ended FAILED`);
  }
}
