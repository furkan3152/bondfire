/**
 * `Send to exchange` (decision 28, I19): one classic transaction from the
 * entry wallet to an exchange, offered in every state (before deploy,
 * before the pass, over the cap, held). It sends the entry wallet's USDC
 * and the XLM above what the account must keep: a plain XLM payment never
 * takes the account below its minimum balance plus `FEE_FLOAT`. `As XLM`
 * (the default) first turns the USDC into XLM in the entry wallet itself,
 * with a bounded minimum, and the exchange gets one plain payment of that
 * minimum and the XLM: a deposit scanner may not credit a path payment.
 * What the conversion brings above the minimum stays in the entry wallet.
 * `As USDC` sends the USDC as USDC.
 */
import type { TrustAsset } from "./preflight.ts";
import { spendableXlm, trustlineBalance, type EntryAccount } from "./reserve.ts";
import { percentOf } from "./units.ts";

/** USDC -> XLM inside an exchange send: the minimum is the fresh quote less 2%. */
export const EXCHANGE_SEND_MIN_PERCENT = 98n;

/** `destMin` of the USDC -> XLM conversion of an exchange send, which is what the exchange gets of it. */
export function exchangeSendMin(quoteXlm: bigint): bigint {
  return percentOf(quoteXlm, EXCHANGE_SEND_MIN_PERCENT);
}

export interface ExchangeSendAmounts {
  /** Plain XLM payment, base units. */
  xlm: bigint;
  /** USDC that leaves the entry wallet (converted to XLM first, or as USDC), base units. */
  usdc: bigint;
}

/** Nothing can be sent. */
export class NothingToSendError extends Error {
  constructor() {
    super("Nothing to send: the entry wallet keeps its reserve and fee float. Nothing was sent.");
  }
}

/**
 * What a send from the entry wallet moves: all of its USDC (or `usdc` when
 * given, at most the balance) and, unless `xlm` is false, every XLM above
 * the minimum balance and `FEE_FLOAT`.
 */
export function exchangeSendAmounts(
  account: EntryAccount | null,
  usdcAsset: TrustAsset,
  opts: { usdc?: bigint; xlm?: boolean } = {},
): ExchangeSendAmounts {
  if (account === null) throw new NothingToSendError();
  const held = trustlineBalance(account, usdcAsset) ?? 0n;
  if (opts.usdc !== undefined && (opts.usdc < 0n || opts.usdc > held)) {
    throw new Error("Not enough USDC. Nothing was sent.");
  }
  const usdc = opts.usdc ?? held;
  const xlm = opts.xlm === false ? 0n : spendableXlm(account, 0n);
  if (usdc === 0n && xlm === 0n) throw new NothingToSendError();
  return { xlm, usdc };
}

/**
 * Whether a landed send ends the exit hold: only when no USDC and no bonds
 * are left in the entry wallet (a sale of those bonds brings USDC the hold
 * must cover), XLM was sent too and no sale is waiting. Otherwise the
 * leftover stays held, because the send is also the newest event in the
 * chain history and no longer holds it there.
 */
export function sendEndsHold(p: {
  usdcLeft: bigint;
  bondsLeft: bigint;
  xlmSent: boolean;
  saleWaiting: boolean;
}): boolean {
  return p.usdcLeft === 0n && p.bondsLeft === 0n && p.xlmSent && !p.saleWaiting;
}
