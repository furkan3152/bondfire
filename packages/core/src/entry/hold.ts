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

import { maxBig, toUnits } from "./units.ts";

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
  transaction_hash?: string;
  /** What a payment or path payment delivered, and in which asset. */
  amount?: string;
  asset_type?: string;
  destination_min?: string;
  asset_balance_changes?: readonly { type: string; from?: string; to?: string }[];
}

/** Ordered positions (Horizon paging tokens) of the events that start and end a hold. */
export interface HoldEvidence {
  lastCampOut: bigint | null;
  lastSweepIn: bigint | null;
  lastSendOut: bigint | null;
}

const later = (a: bigint | null, b: bigint): bigint => (a === null || b > a ? b : a);

/** A classic payment out of the entry wallet, to neither itself nor the camp. */
function isSendOut(op: HorizonOperationLike, entry: string, camp: string): boolean {
  return (
    (op.type === "payment" ||
      op.type === "path_payment_strict_send" ||
      op.type === "path_payment_strict_receive") &&
    op.from === entry &&
    op.to !== undefined &&
    op.to !== entry &&
    op.to !== camp
  );
}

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
    } else if (isSendOut(op, entry, camp)) {
      ev.lastSendOut = later(ev.lastSendOut, at);
    } else if (op.type === "account_merge" && op.account === entry) {
      ev.lastSendOut = later(ev.lastSendOut, at);
    }
  }
  return ev;
}

/**
 * XLM that the last send out of the entry wallet left there: what its
 * USDC -> XLM conversion brought above its minimum (`exchangeSendOperations`
 * in wallet.ts). The sheet says it stays, and the send ended the hold, so
 * the automatic conversion leaves this much aside until a later send. Read
 * from the chain, so a restored device and a lost answer know it too.
 */
export function sendSurplusFromOperations(
  ops: readonly HorizonOperationLike[],
  entry: string,
  camp: string,
): bigint {
  const landed = ops.filter((op) => op.transaction_successful !== false);
  const last = landed
    .filter((op) => isSendOut(op, entry, camp))
    .reduce<HorizonOperationLike | null>(
      (a, b) => (a === null || BigInt(b.paging_token) > BigInt(a.paging_token) ? b : a),
      null,
    );
  if (last?.transaction_hash === undefined) return 0n;
  const conversion = landed.find(
    (op) =>
      op.transaction_hash === last.transaction_hash &&
      op.type === "path_payment_strict_send" &&
      op.from === entry &&
      op.to === entry &&
      op.asset_type === "native",
  );
  if (conversion?.amount === undefined || conversion.destination_min === undefined) return 0n;
  return maxBig(toUnits(conversion.amount) - toUnits(conversion.destination_min), 0n);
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
