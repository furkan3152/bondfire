/**
 * The owner pre-flight of SPEC 3.5 step 4 (I20): before any LMS leaf is
 * used, the recording-mode simulation must have passed, the entry
 * account's available XLM must cover the fee and any new reserve, and every
 * destination trustline must exist and be authorized. If any check fails,
 * nothing is signed and no leaf is spent.
 */
import { BASE_RESERVE, availableXlm, type EntryAccount } from "./reserve.ts";
import { UNIT, ceilDiv, toDecimal } from "./units.ts";

/** A classic asset the entry account must trust to receive a call's output. */
export interface TrustAsset {
  code: string;
  issuer: string;
}

export type PreflightRefusal = "noAccount" | "fee" | "trustline" | "notAuthorized";

/** XLM with two decimals, rounded up to the next cent of an XLM (100,000 stroops). */
const xlmUp = (stroops: bigint): string =>
  toDecimal(ceilDiv(stroops, 100_000n) * 100_000n).slice(0, -5);

/**
 * The pre-flight refused. `message` is the one-line error of SPEC 5.2; nothing was signed.
 * For a `fee` refusal, `missing` is how much XLM the entry account lacks and
 * `needed` what it must have above its reserve, in stroops.
 */
export class PreflightError extends Error {
  constructor(
    readonly reason: PreflightRefusal,
    readonly detail = "",
    readonly missing: bigint | null = null,
    readonly needed: bigint | null = null,
  ) {
    super(
      reason === "fee" && missing !== null && missing > 0n
        ? `Add at least ${xlmUp(missing)} XLM to your entry wallet. Nothing was signed.`
        : reason === "fee" || reason === "noAccount"
          ? "Add XLM to your entry wallet. Nothing was signed."
          : reason === "trustline"
            ? `Your entry wallet cannot receive ${detail} yet. Nothing was signed.`
            : `The issuer paused this token (${detail}). Nothing was signed.`,
    );
  }
}

/**
 * The signed owner request needs a larger fee than the paying account has:
 * only the simulation with the signatures knows the whole fee (verifying
 * them, and restoring archived code). It was not sent; the signed request
 * waits, and asking again sends it or, once it has expired, signs anew.
 */
export class FeeShortError extends Error {
  /**
   * @param needed XLM the account must have above its reserve, stroops
   * @param missing how much of it the account lacks; null when it is not known
   */
  constructor(
    readonly needed: bigint,
    readonly missing: bigint | null,
    options?: ErrorOptions,
  ) {
    const add = missing === null ? "Add XLM" : `Add at least ${xlmUp(missing)} XLM`;
    super(`${add} to your entry wallet for the fee, then try again. Nothing was sent.`, options);
  }
}

/**
 * The most network fee the entry wallet signs without asking the owner, 2
 * XLM. A mainnet deploy or pass is well under it today; far more means that
 * archived contract code has to be restored (docs/MAINNET.md, Upkeep) or
 * that the network's storage price rose.
 */
export const FEE_LIMIT = 2n * UNIT;

/** An answer to the fee question later than this, ms, may be too late for the transaction's time limit (120 s). */
export const FEE_ANSWER_MS = 60_000;

/**
 * The transaction's fee is over {@link FEE_LIMIT} and the owner did not
 * confirm it, or confirmed it too late. It was not signed by the entry
 * wallet and not sent; a signed owner request waits, as after a
 * {@link FeeShortError}, and asking again asks for the fee again.
 */
export class FeeHighError extends Error {
  constructor(
    readonly fee: bigint,
    readonly late = false,
  ) {
    super(
      late
        ? "The network fee was confirmed too late. Try again. Nothing was sent."
        : `The network fee is ${toDecimal(fee)} XLM now and you did not confirm it. Nothing was sent.`,
    );
  }
}

/**
 * Null when the owner transaction may be signed.
 * @param fee the transaction's full fee in stroops (inclusion + resource fee of the simulation)
 * @param newEntries subentries the transaction adds to the paying account
 * @param needs trustlines the receiving account must hold
 * @param receiver the account that receives the call's output, when it is
 *   not the paying account (`npm run exit --fee-source`)
 */
export function ownerPreflight(
  account: EntryAccount | null,
  fee: bigint,
  newEntries: number,
  needs: readonly TrustAsset[],
  receiver: EntryAccount | null = account,
): PreflightError | null {
  if (account === null) return new PreflightError("noAccount");
  const needed = fee + BigInt(newEntries) * BASE_RESERVE;
  const available = availableXlm(account);
  if (available < needed) return new PreflightError("fee", "", needed - available, needed);
  for (const asset of needs) {
    const line = receiver?.trustlines.find(
      (t) => t.code === asset.code && t.issuer === asset.issuer,
    );
    if (line === undefined) return new PreflightError("trustline", asset.code);
    if (!line.authorized) return new PreflightError("notAuthorized", asset.code);
  }
  return null;
}
