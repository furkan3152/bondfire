/**
 * The line a failed gift shows. Before the signed transaction is sent,
 * nothing left the giver's wallet, and the line says so. Once it has been
 * sent, the page cannot tell whether it landed: it says so, and points the
 * giver at their wallet (they have no camp to check) and at the transaction.
 */
import { errorText } from "../ui/errors.ts";
import type { T } from "../ui/strings.ts";

export interface GiftFailure {
  text: string;
  /** The sent transaction's hash, when the failure came after sending. */
  hash: string | null;
}

export function giftFailure(e: unknown, sentHash: string | null, t: T): GiftFailure {
  if (sentHash !== null) return { text: t.giftMaybeSent, hash: sentHash };
  // Nothing went out, so there is nothing for the giver to check first.
  const text = errorText(e, {
    ...t.errors,
    noUsdc: t.giftNoUsdc,
    cantReachSent: t.errors.cantReach,
  });
  return { text: text.includes(t.nothingSent) ? text : `${text} ${t.nothingSent}`, hash: null };
}
