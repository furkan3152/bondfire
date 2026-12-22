/**
 * `LocalAccountFeePayer`: one self-funded G account is the transaction
 * source and pays the fee. Submissions run one at a time, so two buys never
 * build on the same account sequence. Two instances that share the account
 * share that sequence too: `beforeSend` runs after it was read into the
 * transaction, so whatever the other instance lands before that read is there
 * for `beforeSend` to see, and whatever it lands later makes this one's
 * sequence number wrong and the network refuses it.
 *
 * A failure while preparing (simulation, auth signing) or a send that RPC
 * rejects, or a transaction that landed and failed, is rethrown as is. Any
 * other failure after sending is an {@link OutcomeUnknownError}.
 */
import {
  TransactionTimeError,
  prepareCampCall,
  type Chain,
  type ContractCall,
  type EntrySigner,
  type SorobanResult,
} from "@bondfire/core";
import type { Keypair } from "@stellar/stellar-sdk";

import type { BeforeSend, FeePayer } from "./index.ts";
import { OutcomeUnknownError } from "./outcome.ts";

/**
 * `Chain.send` failures that prove the transaction was not applied, or was
 * applied and failed (a {@link TransactionTimeError} is a refusal too).
 */
const KNOWN_OUTCOME =
  /^send failed \((ERROR|TRY_AGAIN_LATER)\)|^transaction [0-9a-f]{64} ended FAILED$/;

export class LocalAccountFeePayer implements FeePayer {
  readonly kind = "local";
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly account: Keypair,
    private readonly prepare: typeof prepareCampCall = prepareCampCall,
  ) {}

  submit(
    chain: Chain,
    call: ContractCall,
    camp: string,
    signCamp: EntrySigner,
    beforeSend?: BeforeSend,
  ) {
    const run = async (): Promise<SorobanResult> => {
      const prepared = await this.prepare(chain, this.account.publicKey(), call, camp, signCamp);
      await beforeSend?.();
      prepared.sign(this.account);
      try {
        return await chain.send(prepared);
      } catch (error) {
        if (error instanceof TransactionTimeError) throw error;
        if (error instanceof Error && KNOWN_OUTCOME.test(error.message)) throw error;
        throw new OutcomeUnknownError(
          error instanceof Error ? error.message.slice(0, 120) : "send failed",
          Buffer.from(prepared.hash()).toString("hex"),
        );
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
