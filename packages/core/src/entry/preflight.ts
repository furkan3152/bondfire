/**
 * The owner pre-flight of SPEC 3.5 step 4 (I20): before any LMS leaf is
 * used, the recording-mode simulation must have passed, the entry
 * account's available XLM must cover the fee and any new reserve, and every
 * destination trustline must exist and be authorized. If any check fails,
 * nothing is signed and no leaf is spent.
 */
import { BASE_RESERVE, availableXlm, type EntryAccount } from "./reserve.ts";
import { ceilDiv, toDecimal } from "./units.ts";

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
 * `missing` is how much XLM the entry account lacks for a `fee` refusal, in stroops.
 */
export class PreflightError extends Error {
  constructor(
    readonly reason: PreflightRefusal,
    readonly detail = "",
    readonly missing: bigint | null = null,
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
  if (available < needed) return new PreflightError("fee", "", needed - available);
  for (const asset of needs) {
    const line = receiver?.trustlines.find(
      (t) => t.code === asset.code && t.issuer === asset.issuer,
    );
    if (line === undefined) return new PreflightError("trustline", asset.code);
    if (!line.authorized) return new PreflightError("notAuthorized", asset.code);
  }
  return null;
}
