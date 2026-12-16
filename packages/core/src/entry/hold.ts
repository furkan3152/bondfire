/**
 * The exit hold (decision 27, I18): conversion and sweep stay off while money
 * taken out of the camp waits in the entry wallet, so take-out proceeds are
 * never moved back into the camp or re-converted.
 *
 * Two sources, either of which holds:
 * - the persisted record, written before a take-out is submitted (it covers
 *   contract tokens that Horizon does not index, such as testnet pUSTRY);
 * - the entry account's history read from Horizon (it survives a restore):
 *   a transfer from the camp newer than the last sweep into the camp and the
 *   last send out of the entry wallet.
 *
 * `Send to exchange` ends the hold; so does `Add wood` with an explicit
 * `Move $X into camp`, whose sweep is the newer event.
 */

/** A sale of taken-out USTRY that has not run yet; it resumes on the next unlock. */
export interface PendingSale {
  /** USTRY to sell, base units. */
  bonds: bigint;
  /** The minimum the signed sheet showed; null when only an explicit tap may sell. */
  atLeast: bigint | null;
  /** USTRY the entry wallet held before the take-out's transfer, base units. */
  baseline: bigint;
}

/** What a resumed sale does: sell, wait for its transfer to land, or give up. */
export type ResumeStep = "sell" | "wait" | "drop";

/**
 * A pending sale sells only once the transfer that brought its bonds has
 * landed (`entryUstry >= baseline + bonds`), so USTRY kept earlier is never
 * sold in its place. While that transfer is still a pending signed entry
 * that has not expired, the sale waits for it; otherwise it is dropped.
 */
export function resumeStep(
  p: PendingSale,
  entryUstry: bigint,
  transferPending: boolean,
): ResumeStep {
  if (entryUstry >= p.baseline + p.bonds) return "sell";
  return transferPending ? "wait" : "drop";
}

/** The persisted hold of one camp. */
export interface ExitHold {
  /** Unix milliseconds of the take-out that set it. */
  since: number;
  /** What was taken out, for the sack line. */
  reason: "takeout" | "sale" | "exit";
  /** Set from the take-out's signature until its sale has run. */
  pendingSale?: PendingSale;
}

/** The fields of a Horizon operation record this module reads. */
export interface HorizonOperationLike {
  type: string;
  paging_token: string;
  transaction_successful?: boolean;
  from?: string;
  to?: string;
  source_account?: string;
  account?: string;
  into?: string;
  asset_balance_changes?: readonly { type: string; from?: string; to?: string }[];
}

/** Ordered positions (Horizon paging tokens) of the events that start and end a hold. */
export interface HoldEvidence {
  lastCampOut: bigint | null;
  lastSweepIn: bigint | null;
  lastSendOut: bigint | null;
}

const later = (a: bigint | null, b: bigint): bigint => (a === null || b > a ? b : a);

/** Reads the hold evidence from the entry account's operations (any order). */
export function holdEvidenceFromOperations(
  ops: readonly HorizonOperationLike[],
  entry: string,
  camp: string,
): HoldEvidence {
  const ev: HoldEvidence = { lastCampOut: null, lastSweepIn: null, lastSendOut: null };
  for (const op of ops) {
    if (op.transaction_successful === false) continue;
    const at = BigInt(op.paging_token);
    if (op.type === "invoke_host_function") {
      for (const c of op.asset_balance_changes ?? []) {
        if (c.type !== "transfer") continue;
        if (c.from === camp && c.to === entry) ev.lastCampOut = later(ev.lastCampOut, at);
        if (c.from === entry && c.to === camp) ev.lastSweepIn = later(ev.lastSweepIn, at);
      }
    } else if (
      op.type === "payment" ||
      op.type === "path_payment_strict_send" ||
      op.type === "path_payment_strict_receive"
    ) {
      if (op.from === entry && op.to !== undefined && op.to !== entry && op.to !== camp) {
        ev.lastSendOut = later(ev.lastSendOut, at);
      }
    } else if (op.type === "account_merge" && op.account === entry) {
      ev.lastSendOut = later(ev.lastSendOut, at);
    }
  }
  return ev;
}

/** Whether the chain history alone holds: a camp transfer newer than every sweep and send. */
export function chainHoldActive(ev: HoldEvidence): boolean {
  if (ev.lastCampOut === null) return false;
  const ended = [ev.lastSweepIn, ev.lastSendOut].reduce<bigint | null>(
    (m, x) => (x === null ? m : later(m, x)),
    null,
  );
  return ended === null || ev.lastCampOut > ended;
}

/**
 * Whether conversion and sweep must stay off. Unknown history (Horizon
 * unreachable) holds too: the sack waits rather than guess.
 */
export function exitHoldActive(local: ExitHold | null, chain: HoldEvidence | null): boolean {
  if (local !== null) return true;
  if (chain === null) return true;
  return chainHoldActive(chain);
}
