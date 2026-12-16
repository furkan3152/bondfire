/**
 * The owner pre-flight of SPEC 3.5 step 4 (I20): before any LMS leaf is
 * used, the recording-mode simulation must have passed, the entry
 * account's available XLM must cover the fee and any new reserve, and every
 * destination trustline must exist and be authorized. If any check fails,
 * nothing is signed and no leaf is spent.
 */
import { BASE_RESERVE, availableXlm, type EntryAccount } from "./reserve.ts";

/** A classic asset the entry account must trust to receive a call's output. */
export interface TrustAsset {
  code: string;
  issuer: string;
}

export type PreflightRefusal = "noAccount" | "fee" | "trustline" | "notAuthorized";

/** The pre-flight refused. `message` is the one-line error of SPEC 5.2; nothing was signed. */
export class PreflightError extends Error {
  constructor(
    readonly reason: PreflightRefusal,
    readonly detail = "",
  ) {
    super(
      reason === "fee" || reason === "noAccount"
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
  if (availableXlm(account) < fee + BigInt(newEntries) * BASE_RESERVE) {
    return new PreflightError("fee");
  }
  for (const asset of needs) {
    const line = receiver?.trustlines.find(
      (t) => t.code === asset.code && t.issuer === asset.issuer,
    );
    if (line === undefined) return new PreflightError("trustline", asset.code);
    if (!line.authorized) return new PreflightError("notAuthorized", asset.code);
  }
  return null;
}
