/**
 * `ChannelsFeePayer`: OpenZeppelin hosted Channels
 * (`@openzeppelin/relayer-plugin-channels`). The call is prepared and its
 * camp entry signed here, exactly as for the local payer; Channels then
 * receives only the host function and the signed auth entries, builds the
 * transaction from one of its channel accounts, simulates it in enforce
 * mode, wraps it in a fee bump paid by its fund account and submits it.
 * The result is confirmed from RPC, not from the service's answer.
 *
 * Failures are sorted by what they prove: a refusal before submission is
 * rethrown as the service's `PluginExecutionError`; a transaction that
 * landed and failed is a plain error; anything else (a timeout, a transport
 * error, an answer with a submission id but no confirmation) is an
 * {@link OutcomeUnknownError}.
 */
import {
  prepareCampCall,
  type Chain,
  type ContractCall,
  type EntrySigner,
  type SorobanResult,
} from "@bondfire/core";
import {
  PluginExecutionError,
  type ChannelsFuncAuthRequest,
  type ChannelsTransactionResponse,
} from "@openzeppelin/relayer-plugin-channels";
import { inspectAuthEntry, rpc, type Transaction } from "@stellar/stellar-sdk";

import type { BeforeSend, FeePayer } from "./index.ts";
import { OutcomeUnknownError, channelsErrorInfo, channelsRefused } from "./outcome.ts";

/** The part of `ChannelsClient` the keeper uses. */
export interface ChannelsSubmitter {
  submitSorobanTransaction(request: ChannelsFuncAuthRequest): Promise<ChannelsTransactionResponse>;
}

/** `{func, auth}` of a prepared one-operation Soroban transaction, base64 XDR. */
export function funcAndAuth(tx: Transaction): ChannelsFuncAuthRequest {
  const [op, ...rest] = tx.operations;
  if (op === undefined || rest.length > 0 || op.type !== "invokeHostFunction") {
    throw new Error("a keeper buy is exactly one contract invocation");
  }
  for (const entry of op.auth ?? []) {
    // Channels builds the transaction from its own account, so an entry
    // that relies on the source account's signature cannot be honoured.
    if (inspectAuthEntry(entry).address === null) {
      throw new Error("Channels accepts address-credential auth entries only");
    }
  }
  return {
    func: op.func.toXdr("base64"),
    auth: (op.auth ?? []).map((a) => a.toXdr("base64")),
  };
}

export class ChannelsFeePayer implements FeePayer {
  readonly kind = "channels";

  constructor(
    private readonly client: ChannelsSubmitter,
    private readonly simulationSource: string,
    private readonly prepare: typeof prepareCampCall = prepareCampCall,
  ) {}

  async submit(
    chain: Chain,
    call: ContractCall,
    camp: string,
    signCamp: EntrySigner,
    beforeSend?: BeforeSend,
  ): Promise<SorobanResult> {
    const prepared = await this.prepare(chain, this.simulationSource, call, camp, signCamp);
    const request = funcAndAuth(prepared);
    await beforeSend?.();
    let sent: ChannelsTransactionResponse;
    try {
      sent = await this.client.submitSorobanTransaction(request);
    } catch (error) {
      if (channelsRefused(error)) throw error;
      if (error instanceof PluginExecutionError) {
        const { code, submitted } = channelsErrorInfo(error);
        if (code === "ONCHAIN_FAILED") {
          throw new Error(`transaction ${submitted ?? "?"} ended FAILED`, { cause: error });
        }
        throw new OutcomeUnknownError(`Channels ${code ?? "error"}`, submitted);
      }
      const what = error instanceof Error ? error.name : "error";
      throw new OutcomeUnknownError(`Channels ${what}`);
    }
    if (!sent.hash) throw new OutcomeUnknownError("Channels returned no transaction hash");
    let final: Awaited<ReturnType<typeof chain.rpc.pollTransaction>>;
    try {
      final = await chain.rpc.pollTransaction(sent.hash, { attempts: 60 });
    } catch {
      throw new OutcomeUnknownError("RPC error while confirming", sent.hash);
    }
    if (final.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`transaction ${sent.hash} ended ${final.status}`);
    }
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new OutcomeUnknownError(`transaction ${final.status}`, sent.hash);
    }
    return { hash: sent.hash, ledger: final.ledger, returnValue: final.returnValue ?? null };
  }
}
