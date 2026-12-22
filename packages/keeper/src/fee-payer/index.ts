/**
 * Who pays for a keeper buy (SPEC decision 14, part b). The keeper hands a
 * prepared camp call to a `FeePayer`; the payer never changes the call or
 * its signed auth entries, it only gets the transaction on chain.
 *
 * - `ChannelsFeePayer`: OpenZeppelin hosted Channels, used only when
 *   `CHANNELS_API_KEY` is set. Channels receives `{func, auth}` and builds,
 *   fee-bumps and submits the transaction from its own accounts.
 * - `LocalAccountFeePayer`: one self-funded G account with a serial queue.
 *
 * With both configured, a buy that Channels refuses before submitting it is
 * paid by the local account. Any other failure (a timeout, a transport
 * error, a submission id without a confirmation) is not paid again,
 * because Channels may already have submitted it (`outcome.ts`).
 */
import { ChannelsClient } from "@openzeppelin/relayer-plugin-channels";
import type { Chain, ContractCall, EntrySigner, SorobanResult } from "@bondfire/core";

import { ChannelsFeePayer } from "./channels.ts";
import { LocalAccountFeePayer } from "./local.ts";
import { channelsRefused } from "./outcome.ts";

export { ChannelsFeePayer, funcAndAuth, type ChannelsSubmitter } from "./channels.ts";
export { LocalAccountFeePayer } from "./local.ts";
export { OutcomeUnknownError, channelsRefused } from "./outcome.ts";

/**
 * Runs once the transaction is prepared and before anything leaves this
 * process; when it throws, nothing is sent and its error is rethrown as is.
 */
export type BeforeSend = () => Promise<void>;

export interface FeePayer {
  readonly kind: "channels" | "local" | "channels_then_local";
  submit(
    chain: Chain,
    call: ContractCall,
    camp: string,
    signCamp: EntrySigner,
    beforeSend?: BeforeSend,
  ): Promise<SorobanResult>;
}

/** Channels first; the local account only when Channels refused the request before submitting it. */
export class FallbackFeePayer implements FeePayer {
  readonly kind = "channels_then_local";
  constructor(
    readonly primary: FeePayer,
    readonly fallback: FeePayer,
    private readonly onFallback: (reason: string) => void = () => undefined,
  ) {}

  async submit(
    chain: Chain,
    call: ContractCall,
    camp: string,
    signCamp: EntrySigner,
    beforeSend?: BeforeSend,
  ): Promise<SorobanResult> {
    try {
      return await this.primary.submit(chain, call, camp, signCamp, beforeSend);
    } catch (error) {
      if (!channelsRefused(error)) throw error;
      this.onFallback("channels_refused");
      return this.fallback.submit(chain, call, camp, signCamp, beforeSend);
    }
  }
}

/** The hosted Channels endpoints (SPEC decision 14). API keys are made by hand on the Channels site; this code never requests one. */
export const CHANNELS_URL = {
  testnet: "https://channels.openzeppelin.com/testnet",
  mainnet: "https://channels.openzeppelin.com",
} as const;

export interface FeePayerSettings {
  network: "testnet" | "mainnet";
  /** `CHANNELS_API_KEY`; Channels is used only when it is set. */
  channelsApiKey: string | undefined;
  /** The local fee account, when one is configured. */
  local: LocalAccountFeePayer | null;
  /**
   * An existing G account used as the source while simulating a call for
   * Channels (it signs nothing and pays nothing).
   */
  simulationSource: string;
  onFallback?: (reason: string) => void;
}

export function selectFeePayer(s: FeePayerSettings): FeePayer {
  const key = s.channelsApiKey?.trim();
  if (!key) {
    if (s.local === null) throw new Error("no fee payer: set CHANNELS_API_KEY or FEE_PAYER_SECRET");
    return s.local;
  }
  const channels = new ChannelsFeePayer(
    new ChannelsClient({ baseUrl: CHANNELS_URL[s.network], apiKey: key }),
    s.simulationSource,
  );
  return s.local === null ? channels : new FallbackFeePayer(channels, s.local, s.onFallback);
}
