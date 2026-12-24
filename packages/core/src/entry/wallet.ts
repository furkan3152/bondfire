/**
 * The entry wallet's chain I/O: trustlines,
 * convert-and-sweep, owner calls under rule 0 paid by the entry account,
 * take-out into the entry account and sends to an exchange. Every decision
 * is taken by the pure rules of this folder; this class only reads the
 * chain, builds the transactions those rules describe and submits them.
 */
import {
  Account,
  AccountRequiresMemoError,
  Asset,
  Memo,
  Networks,
  Operation,
  StrKey,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

import { signVaultEntry } from "../auth.ts";
import {
  OWNER_AUTH_LEDGERS,
  SimulationError,
  calls,
  campAuthEntry,
  checkedCampAddress,
  diagnosticCodes,
  type CampConfig,
  type ContractCall,
} from "../camp.ts";
import { assembleWithMargin, type Chain, type SorobanResult, type TxSigner } from "../chain.ts";
import { toHex } from "../hex.ts";
import { mlDsaKeyHash } from "../keys.ts";
import { signatureLeaf } from "../lms.ts";
import { readMainnetNav, readMainnetXlm } from "../nav.ts";
import { addr, i128, u128, u32 } from "../scval.ts";
import {
  HorizonBehindError,
  MaybeLandedError,
  TransactionFailedError,
  TransactionTimeError,
} from "./failure.ts";
import { fundingMinimum, type EntryNetwork } from "./funding.ts";
import {
  exitHoldActive,
  holdEvidenceFromOperations,
  resumeStep,
  sendSurplusFromOperations,
  type HoldEvidence,
  type HorizonOperationLike,
  type PendingSale,
} from "./hold.ts";
import { pendingAction, sameCall, type PendingEntry } from "./leaf.ts";
import {
  MemoError,
  checkMemoRequired,
  memoRequiredFromData,
  parseExchangeMemo,
  type ExchangeMemo,
} from "./memo.ts";
import { freshNav, type NavReading } from "./nav.ts";
import {
  AlreadyLandedError,
  finishPending,
  runOwnerCall,
  settledPending,
  type EncodedCall,
  type OwnerCallResult,
  type OwnerPorts,
} from "./owner-flow.ts";
import {
  FEE_ANSWER_MS,
  FEE_LIMIT,
  FeeHighError,
  FeeShortError,
  PreflightError,
  ownerPreflight,
  type TrustAsset,
} from "./preflight.ts";
import { XlmPriceError, checkXlmQuote, freshXlmPrice } from "./price.ts";
import { SerialQueue } from "./queue.ts";
import { StellarRefusal, isPriceRefusal, type ResultCodes } from "./refusal.ts";
import {
  FEE_FLOAT,
  SWEEP_FEE,
  availableXlm,
  conversionAllowance,
  entryAccountFromHorizon,
  minimumBalance,
  spendableXlm,
  trustlineBalance,
  type EntryAccount,
} from "./reserve.ts";
import {
  NothingToSendError,
  exchangeSendAmounts,
  exchangeSendMin,
  sendEndsHold,
  type ExchangeSendAmounts,
} from "./send.ts";
import type { EntryStore } from "./store.ts";
import {
  CAMP_CAP,
  conservativeCampValue,
  conversionSend,
  conversionTarget,
  planConfirmedSweep,
  planConversion,
  planSweep,
  type SweepInputs,
  type SweepSkip,
} from "./sweep.ts";
import {
  bestQuote,
  checkTakeOut,
  planTakeOut,
  saleDecision,
  saleMinimum,
  saleOffer,
  type EntryBondOffer,
  type SaleOffer,
  type TakeOutPlan,
} from "./takeout.ts";
import { ledgerDate } from "./time.ts";
import { maxBig, toDecimal, toUnits } from "./units.ts";

/**
 * The contract calls a take-out of `plan` signs, in signing order: the
 * USTRY transfer camp -> entry, then the USDC fuel transfer camp -> entry,
 * each under its own rule-0 signature. A zero amount has no call. The
 * entry wallet's take-out submits exactly these calls, so a sign sheet can
 * decode an entry's invocation against them.
 */
export function takeOutCalls(
  config: Pick<CampConfig, "ustry" | "usdc">,
  camp: string,
  entry: string,
  plan: Pick<TakeOutPlan, "bonds" | "fuel">,
): { bonds: ContractCall | null; fuel: ContractCall | null } {
  return {
    bonds: plan.bonds > 0n ? calls.transfer(config.ustry, camp, entry, plan.bonds) : null,
    fuel: plan.fuel > 0n ? calls.transfer(config.usdc, camp, entry, plan.fuel) : null,
  };
}

/** The network's assets as the entry wallet sees them. */
export interface EntryWalletConfig {
  network: EntryNetwork;
  camp: CampConfig;
  /** Circle USDC as a classic asset (its SAC is `camp.usdc`). */
  usdc: TrustAsset;
  /** USTRY as a classic asset on mainnet; null on testnet (pUSTRY is a contract token). */
  ustry: TrustAsset | null;
  /** Override of the network's camp cap. */
  cap?: bigint;
  /**
   * Source and fee payer of owner calls; the entry key when absent
   * (`npm run exit --fee-source` passes another account).
   */
  feePayer?: TxSigner;
  /** The USTRY NAV source; the RedStone feed on mainnet when absent. */
  readNav?: () => Promise<NavReading>;
  /**
   * The second source of the XLM price (USDC per XLM) that every conversion
   * is checked against. When absent: the RedStone feed on the mainnet
   * ledger, and no check on another ledger, whose XLM has no such price.
   */
  readXlm?: () => Promise<NavReading>;
  /**
   * Asks the owner before a contract call whose fee (stroops) is over
   * {@link FEE_LIMIT} is signed; false signs nothing ({@link FeeHighError}).
   * When absent nothing is asked.
   */
  confirmFee?: (fee: bigint) => Promise<boolean>;
}

/** The owner's public keys, for the camp address and the rule-0 signatures. */
export interface EntryOwner {
  entry: string;
  mldsaPublicKey: Uint8Array;
  lmsPublicKey: Uint8Array;
  salt: Uint8Array;
}

/** The key worker's rule-0 signature: ML-DSA `sig_data` and an LMS signature at `leaf`. */
export type DigestSigner = (
  digest: Uint8Array,
  leaf: number,
) => Promise<{ mldsa: Uint8Array; lms: Uint8Array }>;

/**
 * Why a sale sold nothing:
 * - `price`: the quote, or the pool's own check (`OutMinNotSatisfied`,
 *   #2006, in the simulation or on chain), was below the minimum; nothing
 *   moved (a failed transaction spent only its fee);
 * - `noQuote`: no route or no quote, or no signed minimum; nothing moved;
 * - `failed`: anything else (network, sequence, a failed transaction); the
 *   bonds were read again afterwards and are still in the entry wallet;
 * - `unknown`: the swap failed on this side, but the bonds have left the
 *   entry wallet since, so it may have landed: read the entry wallet.
 */
export type SaleMiss = "price" | "noQuote" | "failed" | "unknown";

/** The entry wallet's sale of taken-out USTRY. */
export type SaleResult =
  | { sold: true; hash: string; usdc: bigint; minimum: bigint }
  /** Kept as USTRY; `offer` is the `Hold to sell at $X` offer (null without a quote). */
  | { sold: false; offer: SaleOffer | null; reason: SaleMiss; error?: string };

/** A signed owner request that may still land ({@link EntryWallet.pendingOwnerCall}). */
export interface PendingOwnerCall {
  /** The contract call, base64 XDR arguments; decode it to say what it does. */
  call: EncodedCall;
  /** The LMS leaf its signature uses. */
  leaf: number;
  /** The last ledger at which it can land. */
  expiration: number;
  /** About when that ledger closes, Unix ms. */
  expiresAt: number;
  /** A transaction carrying it reached the ledger and failed (its signature is public). */
  published: boolean;
}

/** What a send to an exchange would move now, and what stays in the entry wallet. */
export interface ExchangeSendPreview {
  /** What leaves: the plain XLM payment and the USDC (as XLM or as USDC). */
  sent: ExchangeSendAmounts;
  /** What the exchange receives. */
  reaches: {
    /** The one XLM payment; with `As XLM` it includes the USDC's XLM at the conversion's minimum. */
    xlm: bigint;
    /** USDC paid as USDC (`As USDC`), else 0. */
    usdc: bigint;
  };
  /** What stays in the entry wallet. */
  stays: {
    /** XLM kept: the account's minimum balance plus `FEE_FLOAT` (the fee comes from it). */
    xlm: bigint;
    /** With `As XLM`: XLM the conversion is expected to bring above its minimum, which stays too. */
    surplus: bigint;
    /** Bonds in the entry wallet; a send never moves them. */
    bonds: bigint;
  };
  /** False when there is nothing to send. */
  anything: boolean;
  /** With `As XLM`: false when no USDC -> XLM route exists now. */
  route: boolean;
}

/** One step of a take-out that landed, reported as it lands ({@link EntryWallet.takeOut}). */
export type TakeOutStep =
  { step: "bonds" | "fuel"; hash: string } | { step: "sale"; sale: SaleResult };

export interface TakeOutResult {
  /** The USTRY transfer camp -> entry, if any. */
  bondsOut: string | null;
  /** The USDC fuel transfer camp -> entry, if any. */
  fuelOut: string | null;
  /** The sale, when the plan sold. */
  sale: SaleResult | null;
}

export interface SweepResult {
  convert: string | null;
  sweep: string | null;
  /** Why the sweep moved nothing, when it did not. */
  skipped: SweepSkip | "noRoute" | null;
}

const toAsset = (a: TrustAsset) => new Asset(a.code, a.issuer);
export const pathAssets = (
  path: readonly { asset_type: string; asset_code?: string; asset_issuer?: string }[],
) =>
  path.map((p) =>
    p.asset_type === "native" || p.asset_code === undefined || p.asset_issuer === undefined
      ? Asset.native()
      : new Asset(p.asset_code, p.asset_issuer),
  );
const encode = (call: ContractCall): EncodedCall => ({
  contract: call.contract,
  method: call.method,
  args: call.args.map((a) => a.toXdr("base64")),
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Reads of the entry account, one a second, until Horizon shows the last landed transaction. */
const HORIZON_TRIES = 30;

/** The newest ledger that changed the account or a trustline of it, by Horizon's record. */
function changedAt(acc: {
  last_modified_ledger?: number;
  balances: readonly object[];
}): number | null {
  if (acc.last_modified_ledger === undefined) return null;
  const lines = acc.balances.map(
    (b) => (b as { last_modified_ledger?: number }).last_modified_ledger ?? 0,
  );
  return Math.max(acc.last_modified_ledger, ...lines);
}

export class EntryWallet {
  /** Every money operation runs alone (sweep, take-out, sale, send, owner call). */
  private readonly queue = new SerialQueue();
  /** The ledger of the last transaction the RPC server confirmed that changed the entry account. */
  private landedLedger = 0;
  /** The exchange send whose answer was lost, until {@link landedAfterAll} finds it. */
  private unanswered: { hash: string; xlmSent: boolean } | null = null;

  constructor(
    readonly chain: Chain,
    readonly config: EntryWalletConfig,
    readonly signer: TxSigner,
    readonly owner: EntryOwner,
    readonly signDigest: DigestSigner,
    readonly store: EntryStore,
    /** Shown before the band's last-resort leaf reuse; false refuses. */
    readonly confirmReuse: () => Promise<boolean> = () => Promise.resolve(false),
  ) {}

  /** The chain is the mainnet ledger, where the price feed is. */
  private get onMainnet(): boolean {
    return this.chain.network.passphrase === (Networks.PUBLIC as string);
  }

  get cap(): bigint {
    return this.config.cap ?? CAMP_CAP[this.config.network];
  }

  get fundingMinimum(): bigint {
    return fundingMinimum(this.config.network);
  }

  /** Classic trustlines the entry account needs on this network. */
  get trustlines(): TrustAsset[] {
    return this.config.ustry === null ? [this.config.usdc] : [this.config.usdc, this.config.ustry];
  }

  /** The account that pays owner calls (the entry account unless a fee source was given). */
  get feePayer(): TxSigner {
    return this.config.feePayer ?? this.signer;
  }

  /** The entry account, or null while it does not exist. */
  async account(): Promise<EntryAccount | null> {
    return this.accountOf(this.owner.entry);
  }

  /** A classic account, or null while it does not exist. */
  async accountOf(id: string): Promise<EntryAccount | null> {
    try {
      return entryAccountFromHorizon(await this.loadAccount(id));
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 404 || (error as { name?: string }).name === "NotFoundError") return null;
      throw error;
    }
  }

  /**
   * Tells the wallet of a transaction that the RPC server confirmed in
   * `ledger` and that changed the entry account: Horizon can be a ledger or
   * more behind, and the next read of the account waits for it.
   */
  landed(ledger: number): void {
    this.landedLedger = Math.max(this.landedLedger, ledger);
  }

  /**
   * An account from Horizon. The entry account is read again, about
   * {@link HORIZON_TRIES} seconds at most, until its record shows the last
   * {@link landed} transaction: an older one misses bonds that have just
   * arrived and carries a used sequence number.
   */
  private async loadAccount(id: string) {
    for (let attempt = 1; ; attempt++) {
      const acc = await this.chain.horizon.loadAccount(id);
      const seen = id === this.owner.entry ? changedAt(acc) : null;
      if (seen === null || seen >= this.landedLedger) return acc;
      if (attempt >= HORIZON_TRIES) {
        throw new HorizonBehindError();
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  /**
   * `payer`, asking the owner first about a fee over {@link FEE_LIMIT}
   * ({@link EntryWalletConfig.confirmFee}). It asks and never refuses, so an
   * expensive take-out or revoke stays possible. A fee the account cannot
   * pay is not asked about.
   */
  private askingFee(payer: TxSigner): TxSigner {
    const ask = this.config.confirmFee;
    if (ask === undefined) return payer;
    return {
      publicKey: () => payer.publicKey(),
      signTransaction: async (tx) => {
        const fee = BigInt(tx.fee);
        if (fee > FEE_LIMIT) {
          await this.checkFee(payer.publicKey(), fee);
          const asked = Date.now();
          if (!(await ask(fee))) throw new FeeHighError(fee);
          if (Date.now() - asked > FEE_ANSWER_MS) throw new FeeHighError(fee, true);
        }
        return payer.signTransaction(tx);
      },
    };
  }

  /** Throws {@link FeeShortError} when the account `source` cannot pay `fee`. */
  private async checkFee(source: string, fee: bigint): Promise<void> {
    // A Horizon that does not answer now does not hold a signed request back.
    const paying = await this.accountOf(source).catch(() => undefined);
    const refusal = paying === undefined ? null : ownerPreflight(paying, fee, 0, []);
    if (refusal !== null) throw new FeeShortError(fee, refusal.missing);
  }

  /**
   * A Soroban call paid and signed by the entry account. `onSigned` runs
   * once it is signed: a failure before that moved nothing.
   */
  async invoke(
    contract: string,
    method: string,
    args: xdr.ScVal[],
    onSigned?: () => void,
  ): Promise<SorobanResult> {
    const payer = this.askingFee(this.signer);
    const signer: TxSigner = {
      publicKey: () => payer.publicKey(),
      signTransaction: async (tx) => {
        const signed = await payer.signTransaction(tx);
        onSigned?.();
        return signed;
      },
    };
    const result = await this.chain.invokeWith(signer, contract, method, args);
    this.landed(result.ledger);
    return result;
  }

  /**
   * A classic transaction from the entry account; Horizon runs the SEP-29
   * check on submit. A refusal (`StellarRefusal`, `TransactionTimeError`,
   * `MemoError`) moved nothing; without an answer it throws
   * `MaybeLandedError`.
   */
  private async classic(ops: xdr.Operation[], memo?: Memo): Promise<string> {
    const account = await this.loadAccount(this.owner.entry);
    const b = await this.chain.builder(
      new Account(account.accountId(), account.sequenceNumber()),
      "classic",
    );
    for (const op of ops) b.addOperation(op);
    if (memo) b.addMemo(memo);
    const signed = await this.signer.signTransaction(b.build());
    try {
      return (await this.chain.horizon.submitTransaction(signed)).hash;
    } catch (error) {
      // SEP-29: the destination requires a memo and the transaction has none.
      if (error instanceof AccountRequiresMemoError) {
        throw new MemoError("required");
      }
      const codes = (error as { response?: { data?: { extras?: { result_codes?: ResultCodes } } } })
        .response?.data?.extras?.result_codes;
      if (codes?.transaction === "tx_too_late")
        throw this.chain.timeRefusal("late", toHex(signed.hash()));
      if (codes?.transaction === "tx_too_early")
        throw this.chain.timeRefusal("early", toHex(signed.hash()));
      if (codes) throw new StellarRefusal(codes, { cause: error });
      throw new MaybeLandedError(toHex(signed.hash()), { cause: error });
    }
  }

  /**
   * Whether a classic transaction whose answer was lost has landed, read
   * from Horizon for about `tries` x 2 seconds: false when it reached the
   * ledger and failed, null when it is not there (yet) or Horizon does not
   * answer. An exchange send found this way ends the exit hold as one that
   * was answered does.
   */
  async landedAfterAll(hash: string, tries = 10): Promise<boolean | null> {
    const landed = await this.onLedger(hash, tries);
    const send = this.unanswered;
    if (landed !== null && send?.hash === hash) {
      this.unanswered = null;
      if (landed) await this.queue.run(() => this.settleSend(send.xlmSent));
    }
    return landed;
  }

  private async onLedger(hash: string, tries: number): Promise<boolean | null> {
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        return (await this.chain.horizon.transactions().transaction(hash).call()).successful;
      } catch {
        if (attempt < tries) await new Promise((r) => setTimeout(r, 2_000));
      }
    }
    return null;
  }

  /**
   * Onboarding: one classic transaction adding every missing trustline
   * (USDC, and USTRY on mainnet). Null when none is missing.
   */
  async addTrustlines(): Promise<string | null> {
    return this.queue.run(() => this.addTrustlinesNow());
  }

  private async addTrustlinesNow(): Promise<string | null> {
    const acc = await this.account();
    if (acc === null) throw new Error("The entry wallet has not received XLM yet.");
    const missing = this.trustlines.filter((t) => trustlineBalance(acc, t) === null);
    if (missing.length === 0) return null;
    return this.classic(missing.map((t) => Operation.changeTrust({ asset: toAsset(t) })));
  }

  /** The camp address of the owner's keys, computed here ({@link checkedCampAddress}). */
  predictedCamp(): Promise<string> {
    return checkedCampAddress(this.chain, this.config.camp.factory, {
      mldsaKeyHash: mlDsaKeyHash(this.owner.mldsaPublicKey),
      lmsPublicKey: this.owner.lmsPublicKey,
      salt: this.owner.salt,
    });
  }

  /** The camp is the seed's own and the factory registered it (`is_vault`). */
  async isOwnCamp(camp: string): Promise<boolean> {
    if (camp !== (await this.predictedCamp())) return false;
    return (await this.chain.read(this.config.camp.factory, "is_vault", [addr(camp)])) === true;
  }

  /** The entry account's recent history as hold evidence; null when Horizon cannot be read. */
  async holdEvidence(camp: string): Promise<HoldEvidence | null> {
    return this.evidenceIn(await this.history(), camp);
  }

  private evidenceIn(ops: HorizonOperationLike[] | null, camp: string): HoldEvidence | null {
    return ops === null ? null : holdEvidenceFromOperations(ops, this.owner.entry, camp);
  }

  /** The entry account's last 200 operations; null when Horizon cannot be read. */
  private async history(): Promise<HorizonOperationLike[] | null> {
    try {
      const page = await this.chain.horizon
        .operations()
        .forAccount(this.owner.entry)
        .order("desc")
        .limit(200)
        .call();
      return page.records;
    } catch (error) {
      return (error as { response?: { status?: number } }).response?.status === 404 ? [] : null;
    }
  }

  /** Whether conversion and sweep are held for a take-out. */
  async held(camp: string): Promise<boolean> {
    return exitHoldActive(await this.store.loadHold(), await this.holdEvidence(camp));
  }

  /**
   * Bonds in the entry wallet, base units. On mainnet USTRY is a classic
   * asset: its balance is the entry account's trustline, and 0 without a
   * trustline or before the account exists (the asset contract's `balance`
   * of an account without the trustline throws `Error(Contract, #13)`,
   * which stopped the whole view). On testnet pUSTRY is a contract token
   * with no trustline, and its contract is read.
   * @param acc the entry account when already loaded
   */
  async entryBondBalance(acc?: EntryAccount | null): Promise<bigint> {
    if (this.config.ustry !== null) {
      const account = acc === undefined ? await this.account() : acc;
      return account === null ? 0n : (trustlineBalance(account, this.config.ustry) ?? 0n);
    }
    return this.tokenBalance(this.config.camp.ustry, this.owner.entry);
  }

  /**
   * The signed owner request that may still land, or null. Settles first
   * what the chain already decided: a landed entry is cleared, and an expired
   * one is cleared (and a take-out's exit hold with it, see
   * {@link takeOutExpired}). While it is returned, any other owner request is
   * refused with `PendingOtherCallError`; the same request again sends it.
   */
  async pendingOwnerCall(camp: string): Promise<PendingOwnerCall | null> {
    return this.queue.run(async () => {
      let latest = 0;
      const { state } = await settledPending(
        this.store,
        async () => (latest = (await this.chain.rpc.getLatestLedger()).sequence),
        async () => Number(await this.chain.read(camp, "lms_next_leaf")),
        (entry) => this.takeOutExpired(camp, entry),
      );
      const entry = state.entry;
      if (entry === null) return null;
      return {
        call: entry.call,
        leaf: entry.leaf,
        expiration: entry.expiration,
        expiresAt: ledgerDate(entry.expiration, latest, (await this.chain.networkNow()) * 1000),
        published: entry.published === true,
      };
    });
  }

  /**
   * A take-out transfer whose signed entry expired without landing: the
   * exit hold it set no longer protects anything of that take-out, so it is
   * cleared, unless the entry wallet still holds money it must keep out of
   * the camp.
   * - The bond transfer is the take-out's first call, so nothing of that
   *   take-out left the camp. The hold stays when an earlier pending sale's
   *   bonds have already arrived. Otherwise the expired take-out's sale is
   *   dropped, and the hold is cleared only when the entry wallet holds no
   *   bonds and no USDC: those may be an earlier take-out's proceeds, which
   *   on testnet only this record protects (pUSTRY transfers and USDC from a
   *   pool sale are not in the camp's Horizon history).
   * - The fuel transfer comes after the bonds: the hold is cleared only
   *   when the entry wallet holds no bonds, no USDC and no sale waits.
   * Money from an earlier landed take-out that Horizon indexes also stays
   * held by the chain history (`chainHoldActive`).
   */
  private async takeOutExpired(camp: string, entry: PendingEntry): Promise<void> {
    if (entry.call.method !== "transfer" || entry.call.args.length < 2) return;
    const [from, to] = entry.call.args
      .slice(0, 2)
      .map((a) => scValToNative(xdr.ScVal.fromXdr(a, "base64")) as unknown);
    if (from !== camp || to !== this.owner.entry) return;
    const hold = await this.store.loadHold();
    if (hold === null) return;
    const acc = await this.account();
    const bonds = await this.entryBondBalance(acc);
    const usdc = acc === null ? 0n : (trustlineBalance(acc, this.config.usdc) ?? 0n);
    if (entry.call.contract === this.config.camp.ustry) {
      const sale = hold.pendingSale;
      if (sale !== undefined && resumeStep(sale, bonds, false) === "sell") return;
      await this.store.saveHold(
        bonds === 0n && usdc === 0n ? null : { since: hold.since, reason: hold.reason },
      );
    } else if (entry.call.contract === this.config.camp.usdc) {
      if (bonds === 0n && usdc === 0n && hold.pendingSale === undefined) {
        await this.store.saveHold(null);
      }
    }
  }

  /**
   * The NAV when the feed answers with a fresh reading, which
   * is then kept as the last good NAV; null when it is unavailable.
   */
  private async currentNav(): Promise<bigint | null> {
    const read =
      this.config.readNav ??
      (() => (this.onMainnet ? readMainnetNav(this.chain) : readMainnetNav()));
    let nav: bigint | null;
    try {
      nav = freshNav(await read(), nowSeconds());
    } catch {
      return null;
    }
    if (nav !== null) await this.store.saveLastNav(nav);
    return nav;
  }

  /**
   * Refuses a conversion of `xlm` against `usdc` whose quote the second
   * source does not confirm ({@link XlmPriceError}): the quote, its minimum
   * and its route all come from Horizon.
   */
  private async checkXlmPrice(xlm: bigint, usdc: bigint): Promise<void> {
    const read = this.config.readXlm ?? (this.onMainnet ? () => readMainnetXlm(this.chain) : null);
    if (read === null) return;
    const price = await read().then(
      async (reading) => freshXlmPrice(reading, await this.chain.networkNow()),
      () => null,
    );
    checkXlmQuote(xlm, usdc, price);
  }

  /**
   * XLM the automatic conversion leaves aside: the next fees, what an owner
   * request was refused for, and what the last send said stays (`ops`).
   */
  private async conversionReserve(
    camp: string,
    ops: readonly HorizonOperationLike[],
  ): Promise<bigint> {
    return (
      conversionAllowance(this.config.network) +
      ((await this.store.loadFeeNeed()) ?? 0n) +
      sendSurplusFromOperations(ops, this.owner.entry, camp)
    );
  }

  /** The camp value for the cap (conservative; null when unknown). */
  async campValue(camp: string): Promise<bigint | null> {
    const cfg = this.config.camp;
    const bonds = (await this.chain.read(cfg.ustry, "balance", [addr(camp)])) as bigint;
    const fuel = (await this.chain.read(cfg.usdc, "balance", [addr(camp)])) as bigint;
    const nav = await this.currentNav();
    let poolQuote: bigint | null = null;
    if (bonds > 0n) {
      try {
        poolQuote = (await this.chain.read(cfg.pool, "estimate_swap", [
          u32(cfg.ustryIdx),
          u32(cfg.usdcIdx),
          u128(bonds),
        ])) as bigint;
      } catch {
        poolQuote = null;
      }
    }
    return conservativeCampValue({
      bonds,
      fuel,
      nav,
      poolQuote,
      lastGoodNav: await this.store.loadLastNav(),
    });
  }

  private async sweepInputs(
    camp: string,
    explicit: boolean,
  ): Promise<(SweepInputs & { reserve: bigint }) | null> {
    const acc = await this.account();
    if (acc === null) return null;
    // One reading decides both the hold and the reserve; without it nothing is converted.
    const ops = await this.history();
    const held = exitHoldActive(await this.store.loadHold(), this.evidenceIn(ops, camp));
    const reserve = await this.conversionReserve(camp, ops ?? []);
    return {
      reserve,
      network: this.config.network,
      cap: this.cap,
      held: explicit ? false : held,
      nextLeaf: Number(await this.chain.read(camp, "lms_next_leaf")),
      ownCamp: await this.isOwnCamp(camp),
      campValue: await this.campValue(camp),
      entryUsdc: trustlineBalance(acc, this.config.usdc) ?? 0n,
      spendableXlm: spendableXlm(acc, reserve),
    };
  }

  /**
   * Converts XLM to USDC for the room under the cap and sweeps USDC into the
   * camp. `confirmed` is the user's explicit `Move $X into camp` with its $X:
   * no conversion runs, at most $X moves, and the exit hold ends once that
   * sweep has landed. A price that the second source does not confirm stops
   * the conversion, not the sweep; when nothing else moved,
   * {@link XlmPriceError} says so.
   */
  async convertAndSweep(
    camp: string,
    confirmed: bigint | null = null,
    onMove: () => void = () => undefined,
  ): Promise<SweepResult> {
    return this.queue.run(() => this.convertAndSweepNow(camp, confirmed, onMove));
  }

  private async convertAndSweepNow(
    camp: string,
    confirmed: bigint | null,
    onMove: () => void,
  ): Promise<SweepResult> {
    const before = await this.sweepInputs(camp, confirmed !== null);
    if (before === null) return { convert: null, sweep: null, skipped: "nothingToMove" };

    let convert: string | null = null;
    let unchecked: XlmPriceError | null = null;
    let skipped: SweepResult["skipped"] = null;
    if (confirmed === null) {
      const target = conversionTarget(before);
      if (typeof target === "bigint") {
        try {
          convert = await this.convert(target, before.spendableXlm, onMove);
        } catch (error) {
          if (!(error instanceof XlmPriceError)) throw error;
          unchecked = error;
        }
        if (convert === null) skipped = "noRoute";
      } else {
        skipped = target;
      }
    }

    const acc = await this.account();
    if (acc === null) return { convert, sweep: null, skipped: "nothingToMove" };
    const after: SweepInputs = {
      ...before,
      entryUsdc: trustlineBalance(acc, this.config.usdc) ?? 0n,
      spendableXlm: spendableXlm(acc, before.reserve),
    };
    // The conversion left its own fee and the sweep's bound above the float,
    // so the sweep's bound is still there after the conversion was paid.
    const forFees = maxBig(availableXlm(acc) - FEE_FLOAT, 0n);
    const sweepFee = SWEEP_FEE[this.config.network];
    const plan =
      confirmed === null
        ? planSweep(after, forFees, sweepFee)
        : planConfirmedSweep(after, confirmed, forFees, sweepFee);
    if (typeof plan === "string") {
      if (unchecked !== null) throw unchecked;
      // USDC that waits beside a full account: say so, whatever the conversion said.
      return { convert, sweep: null, skipped: plan === "overCap" ? plan : (skipped ?? plan) };
    }
    // A take-out may have set the hold since the inputs were read.
    if (confirmed === null && (await this.held(camp))) {
      return { convert, sweep: null, skipped: "held" };
    }
    onMove();
    const result = await this.invoke(this.config.camp.usdc, "transfer", [
      addr(this.owner.entry),
      addr(camp),
      i128(plan.amount),
    ]);
    if (confirmed !== null) {
      // The sweep landed; a sale that still waits keeps the hold.
      const hold = await this.store.loadHold();
      if (hold?.pendingSale === undefined) await this.store.saveHold(null);
    }
    return { convert, sweep: result.hash, skipped: null };
  }

  /** A strict-send XLM -> USDC conversion to the entry account itself; null without a route. */
  private async convert(
    targetUsdc: bigint,
    spendable: bigint,
    onMove: () => void,
  ): Promise<string | null> {
    const usdc = toAsset(this.config.usdc);
    const receive = await this.chain.horizon
      .strictReceivePaths([Asset.native()], usdc, toDecimal(targetUsdc))
      .call();
    const needed = receive.records[0];
    if (!needed) return null;
    const sendXlm = conversionSend(spendable, toUnits(needed.source_amount));
    if (sendXlm === 0n) return null;
    const send = await this.chain.horizon
      .strictSendPaths(Asset.native(), toDecimal(sendXlm), [usdc])
      .call();
    const best = send.records[0];
    if (!best) return null;
    const quoted = toUnits(best.destination_amount);
    const plan = planConversion(sendXlm, quoted);
    if (plan === null) return null;
    await this.checkXlmPrice(sendXlm, quoted);
    onMove();
    return this.classic([
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: toDecimal(plan.sendXlm),
        destination: this.owner.entry,
        destAsset: usdc,
        destMin: toDecimal(plan.destMin),
        path: pathAssets(best.path),
      }),
    ]);
  }

  /**
   * An owner call under rule 0, paid by the entry account, with the
   * pre-flight before any leaf and the pending-entry resubmission.
   * @param needs trustlines the call's output needs in the entry account
   */
  async ownerCall(
    camp: string,
    call: ContractCall,
    needs: readonly TrustAsset[] = [],
    onSigned?: () => Promise<void>,
  ): Promise<OwnerCallResult<SorobanResult>> {
    return this.queue.run(() => this.ownerCallNow(camp, call, needs, onSigned));
  }

  /**
   * `Finish the earlier request`: sends the pending signed owner request
   * again exactly as it was signed, with its own arguments, so a price
   * ceiling or a sale quote read again since does not matter. Nothing new
   * is signed. Null when nothing is pending any more (it expired; see
   * {@link pendingOwnerCall}); `AlreadyLandedError` when it has landed.
   */
  async finishPendingOwnerCall(camp: string): Promise<OwnerCallResult<SorobanResult> | null> {
    return this.queue.run(() =>
      this.keepingFee(() => finishPending(this.ownerPorts(camp), this.store)),
    );
  }

  private ownerCallNow(
    camp: string,
    call: ContractCall,
    needs: readonly TrustAsset[] = [],
    onSigned?: () => Promise<void>,
  ): Promise<OwnerCallResult<SorobanResult>> {
    return this.keepingFee(() =>
      runOwnerCall(this.ownerPorts(camp, needs), this.store, encode(call), onSigned),
    );
  }

  /**
   * Runs an owner request; when it stops because the entry account cannot
   * pay its fee, or the owner did not confirm a high one, that XLM is kept
   * out of the automatic conversion until an owner request lands, so what
   * the owner adds is still there.
   */
  private async keepingFee<R>(request: () => Promise<R | null>): Promise<R> {
    try {
      const result = await request();
      if (result !== null) await this.store.saveFeeNeed(null);
      return result as R;
    } catch (error) {
      if (error instanceof AlreadyLandedError) await this.store.saveFeeNeed(null);
      const needed =
        error instanceof FeeShortError || error instanceof PreflightError
          ? error.needed
          : error instanceof FeeHighError
            ? error.fee
            : null;
      if (needed !== null && this.feePayer.publicKey() === this.owner.entry) {
        await this.store.saveFeeNeed(needed);
      }
      throw error;
    }
  }

  /** The chain and key-worker side of an owner call ({@link runOwnerCall}). */
  private ownerPorts(
    camp: string,
    needs: readonly TrustAsset[] = [],
  ): OwnerPorts<xdr.SorobanAuthorizationEntry, SorobanResult> {
    const chain = this.chain;
    const payer = this.feePayer;
    const source = payer.publicKey();
    const passphrase = chain.network.passphrase;
    const cfg = this.config.camp;
    let rpcAccount: Account | null = null;
    /** The ledger the signature's expiration counts from, checked before a leaf is reserved. */
    let signingLedger: number | null = null;
    const decode = (c: EncodedCall): ContractCall => ({
      ...c,
      args: c.args.map((a) => xdr.ScVal.fromXdr(a, "base64")),
    });
    const build = async (
      c: EncodedCall,
      auth?: xdr.SorobanAuthorizationEntry[],
    ): Promise<Transaction> => {
      if (rpcAccount === null) throw new Error("account not loaded");
      return (await chain.builder(new Account(rpcAccount.accountId(), rpcAccount.sequenceNumber())))
        .addOperation(
          Operation.invokeContractFunction({
            contract: c.contract,
            function: c.method,
            args: decode(c).args,
            ...(auth === undefined ? {} : { auth }),
          }),
        )
        .build();
    };
    const loadAccount = async () => {
      rpcAccount = await chain.rpc.getAccount(source);
    };

    return {
      record: async (c) => {
        await loadAccount();
        const sim = await chain.rpc.simulateTransaction(await build(c));
        if (rpc.Api.isSimulationError(sim)) {
          throw new SimulationError(sim.error, diagnosticCodes(sim.events));
        }
        return {
          fee: BigInt(sim.minResourceFee) + BigInt(await chain.inclusionFee()),
          // Checked against the call here, before a leaf is reserved.
          recorded: campAuthEntry(sim.result?.auth ?? [], decode(c), camp),
        };
      },
      preflight: async (fee) => {
        const refusal = ownerPreflight(
          await this.accountOf(source),
          fee,
          0,
          needs,
          source === this.owner.entry ? undefined : await this.account(),
        );
        if (refusal === null) signingLedger = await chain.signingLedger();
        return refusal;
      },
      mark: async () => Number(await chain.read(camp, "lms_next_leaf")),
      latestLedger: async () => (await chain.rpc.getLatestLedger()).sequence,
      sign: async (entry, leaf) => {
        if (signingLedger === null) throw new Error("the pre-flight has not run");
        const expiration = signingLedger + OWNER_AUTH_LEDGERS;
        const signed = await signVaultEntry(entry, {
          networkPassphrase: passphrase,
          expirationLedger: expiration,
          // One invocation, under rule 0: an owner call carries no other.
          ruleIds: [0],
          sign: async (digest) => {
            const sigs = await this.signDigest(digest, leaf);
            if (signatureLeaf(sigs.lms) !== leaf) {
              throw new Error("LMS signature uses another leaf");
            }
            return [
              {
                verifier: cfg.mldsaVerifier,
                keyData: mlDsaKeyHash(this.owner.mldsaPublicKey),
                sigData: sigs.mldsa,
              },
              {
                verifier: cfg.lmsVerifier,
                keyData: this.owner.lmsPublicKey,
                sigData: sigs.lms,
              },
            ];
          },
        });
        return { auth: [signed.toXdr("base64")], expiration };
      },
      submit: async (c, auth) => {
        await loadAccount();
        const tx = await build(
          c,
          auth.map((a) => xdr.SorobanAuthorizationEntry.fromXdr(a, "base64")),
        );
        // Waits out a pool change in the simulated ledger (footprint miss, testnet 21 Dec).
        const enforced = await chain.simulateSettled(tx);
        if (rpc.Api.isSimulationError(enforced)) {
          throw new SimulationError(enforced.error, diagnosticCodes(enforced.events));
        }
        const prepared = assembleWithMargin(tx, enforced);
        // The whole fee is known only now, with the signatures in the simulation.
        const fee = BigInt(prepared.fee);
        await this.checkFee(source, fee);
        let result: SorobanResult;
        try {
          result = await chain.send(await this.askingFee(payer).signTransaction(prepared));
        } catch (error) {
          if (
            error instanceof Error &&
            /^send failed .*txInsufficientBalance/.test(error.message)
          ) {
            throw new FeeShortError(fee, null, { cause: error });
          }
          throw error;
        }
        if (source === this.owner.entry || this.reachesEntry(c)) this.landed(result.ledger);
        return result;
      },
      random: () => {
        const r = new Uint32Array(1);
        crypto.getRandomValues(r);
        return (r[0] ?? 0) % 12;
      },
      confirmReuse: this.confirmReuse,
      pause: () => chain.nextLedger(),
      onExpired: (entry) => this.takeOutExpired(camp, entry),
    };
  }

  /** Whether a landed owner call changed the entry account without its paying for it. */
  private reachesEntry(c: EncodedCall): boolean {
    // Testnet's pUSTRY is a contract token: Horizon's account record does not show it.
    if (c.contract === this.config.camp.ustry && this.config.ustry === null) return false;
    return c.method === "transfer" && c.args[1] === addr(this.owner.entry).toXdr("base64");
  }

  /** NAV for the sale minimum: the RedStone feed on mainnet; none on testnet. */
  private async saleNav(): Promise<bigint | null> {
    if (this.config.network === "testnet") return null;
    return this.currentNav();
  }

  /** The pool's quote for selling `bonds` USTRY to USDC. */
  private async poolSaleQuote(bonds: bigint): Promise<bigint> {
    const cfg = this.config.camp;
    return (await this.chain.read(cfg.pool, "estimate_swap", [
      u32(cfg.ustryIdx),
      u32(cfg.usdcIdx),
      u128(bonds),
    ])) as bigint;
  }

  /** The classic DEX route USTRY -> USDC (mainnet only), with its quote; null when there is none. */
  private async classicSaleRoute(bonds: bigint): Promise<{ quote: bigint; path: Asset[] } | null> {
    if (this.config.ustry === null) return null;
    const paths = await this.chain.horizon
      .strictSendPaths(toAsset(this.config.ustry), toDecimal(bonds), [toAsset(this.config.usdc)])
      .call();
    const best = paths.records[0];
    return best === undefined
      ? null
      : { quote: toUnits(best.destination_amount), path: pathAssets(best.path) };
  }

  /** Both ways to sell `bonds`, read now; `unread` when one could not be read. */
  private async saleRoutes(bonds: bigint) {
    let unread = false;
    const failed = () => {
      unread = true;
      return null;
    };
    const [classic, pool] = await Promise.all([
      this.classicSaleRoute(bonds).catch(failed),
      this.poolSaleQuote(bonds).catch(failed),
    ]);
    return { classic, pool, best: bestQuote(classic?.quote ?? null, pool), unread };
  }

  private async tokenBalance(token: string, holder: string): Promise<bigint> {
    return (await this.chain.read(token, "balance", [addr(holder)])) as bigint;
  }

  /**
   * The `Take out` sheet's plan: everything the camp holds as USTRY and
   * USDC fuel, and with `As USDC` the sale minimum
   * max(NAV x 0.995, quote x 0.995) (testnet: quote x 0.995). The sheet
   * shows this plan and {@link takeOut} executes exactly it. An asset its
   * issuer has frozen stays in the camp (`plan.frozen`) and does not hold
   * the other one back.
   */
  async quoteTakeOut(camp: string, asUsdc: boolean): Promise<TakeOutPlan> {
    const cfg = this.config.camp;
    const inCamp = {
      bonds: await this.tokenBalance(cfg.ustry, camp),
      fuel: await this.tokenBalance(cfg.usdc, camp),
    };
    const stopped = await this.frozenAssets(camp);
    const frozen = {
      bonds: stopped.bonds ? inCamp.bonds : 0n,
      fuel: stopped.fuel ? inCamp.fuel : 0n,
    };
    const bonds = inCamp.bonds - frozen.bonds;
    const fuel = inCamp.fuel - frozen.fuel;
    let quote: bigint | null = null;
    let nav: bigint | null = null;
    if (asUsdc && bonds > 0n) {
      quote = (await this.saleRoutes(bonds)).best;
      nav = await this.saleNav();
    }
    return planTakeOut({
      bonds,
      fuel,
      asUsdc,
      minimum: saleMinimum(this.config.network, bonds, quote, nav),
      frozen,
    });
  }

  /**
   * Which assets their issuers have frozen, in the camp or (with
   * `toEntry`) in the entry account, so that a transfer between them
   * would be refused. A contract token has no issuer that can freeze it.
   */
  async frozenAssets(camp: string, toEntry = true): Promise<{ bonds: boolean; fuel: boolean }> {
    const acc = toEntry ? await this.account() : null;
    const frozen = async (token: string, asset: TrustAsset | null): Promise<boolean> => {
      if (asset === null) return false;
      const line = acc?.trustlines.find((t) => t.code === asset.code && t.issuer === asset.issuer);
      if (line?.authorized === false) return true;
      return (await this.chain.read(token, "authorized", [addr(camp)])) !== true;
    };
    return {
      bonds: await frozen(this.config.camp.ustry, this.config.ustry),
      fuel: await frozen(this.config.camp.usdc, this.config.usdc),
    };
  }

  /**
   * Persists the exit hold with `pendingSale`; a take-out without one keeps
   * the sale that waits, and a finished sale drops it.
   */
  private async setHold(reason: "takeout" | "sale", pendingSale?: PendingSale): Promise<void> {
    const current = await this.store.loadHold();
    const keep = pendingSale ?? (reason === "takeout" ? current?.pendingSale : undefined);
    await this.store.saveHold({
      since: Date.now(),
      reason,
      ...(keep === undefined ? {} : { pendingSale: keep }),
    });
  }

  /**
   * Take out what `plan` shows: USTRY and USDC fuel from the
   * camp to the entry account, one rule-0 signature each, then with
   * `As USDC` the sale at or above the minimum the sheet showed. The exit
   * hold is set after each signature and before its submit, so the money
   * is never swept back.
   */
  async takeOut(
    camp: string,
    plan: TakeOutPlan,
    onStep?: (step: TakeOutStep) => void,
  ): Promise<TakeOutResult> {
    return this.queue.run(() => this.takeOutNow(camp, plan, onStep));
  }

  /**
   * @param onStep called as each transfer lands and when the sale ends, so a
   *   caller still knows what left the camp when a later step throws
   */
  private async takeOutNow(
    camp: string,
    plan: TakeOutPlan,
    onStep?: (step: TakeOutStep) => void,
  ): Promise<TakeOutResult> {
    const cfg = this.config.camp;
    const entry = this.owner.entry;
    // The live balances, not the last poll: nothing beyond the sheet ever leaves.
    checkTakeOut(
      plan,
      await this.tokenBalance(cfg.ustry, camp),
      await this.tokenBalance(cfg.usdc, camp),
    );
    const usdcLine = [this.config.usdc];
    const signed = takeOutCalls(cfg, camp, entry, plan);
    let bondsOut: string | null = null;
    let fuelOut: string | null = null;
    let sale: SaleResult | null = null;
    if (signed.bonds !== null) {
      const needs = this.config.ustry === null ? usdcLine : this.trustlines;
      const pending: PendingSale | undefined = plan.sell
        ? {
            bonds: plan.bonds,
            atLeast: plan.atLeast,
            baseline: await this.entryBondBalance(),
          }
        : undefined;
      const r = await this.ownerCallNow(camp, signed.bonds, needs, () =>
        this.setHold("takeout", pending),
      );
      bondsOut = r.result.hash;
      onStep?.({ step: "bonds", hash: bondsOut });
      if (pending !== undefined) {
        sale = await this.runSale(pending);
        onStep?.({ step: "sale", sale });
      }
    }
    if (signed.fuel !== null) {
      const r = await this.ownerCallNow(camp, signed.fuel, usdcLine, () => this.setHold("takeout"));
      fuelOut = r.result.hash;
      onStep?.({ step: "fuel", hash: fuelOut });
    }
    return { bondsOut, fuelOut, sale };
  }

  /** Runs a pending sale; without a signed minimum it only offers the current price. */
  private async runSale(p: PendingSale): Promise<SaleResult> {
    if (p.atLeast === null) {
      const offer = saleOffer(p.bonds, (await this.saleRoutes(p.bonds)).best);
      await this.setHold("sale");
      return { sold: false, offer, reason: "noQuote" };
    }
    return this.sellNowAt(p.bonds, p.atLeast);
  }

  /**
   * Sells `bonds` USTRY in the entry wallet for at least `atLeast` USDC,
   * through the better of the classic strict-send route (mainnet) and the
   * pool from the entry account, then through the other one when the first
   * surely moved nothing. Both use `atLeast` as the minimum; below it
   * nothing is sold and the USTRY is kept with a `Hold to sell at $X` offer for
   * the same bonds. A pool that cannot be used (paused, or its fee cannot be
   * paid) does not keep the bonds from the classic market. A classic failure
   * other than a price refusal may have landed, so it is thrown and the pool
   * is not tried.
   */
  async sell(bonds: bigint, atLeast: bigint): Promise<SaleResult> {
    return this.queue.run(() => this.sellNowAt(bonds, atLeast));
  }

  private async sellNowAt(bonds: bigint, atLeast: bigint): Promise<SaleResult> {
    const cfg = this.config.camp;
    const entry = this.owner.entry;
    const held = await this.entryBondBalance();
    if (held < bonds) {
      throw new Error("The entry wallet holds less USTRY than this sale. Nothing was sold.");
    }
    // Before anything is sent: a sale whose answer is lost has its USDC held too.
    await this.setHold("sale", (await this.store.loadHold())?.pendingSale);
    const before = await this.tokenBalance(cfg.usdc, entry);
    const sold = async (hash: string): Promise<SaleResult> => {
      await this.setHold("sale");
      const usdc = (await this.tokenBalance(cfg.usdc, entry)) - before;
      return { sold: true, hash, usdc: maxBig(usdc, 0n), minimum: atLeast };
    };

    const { classic, pool, best } = await this.saleRoutes(bonds);
    const overClassic = async (): Promise<string | null> => {
      if (classic === null || this.config.ustry === null) return null;
      const d = saleDecision(atLeast, classic.quote);
      if (!d.sell) return null;
      try {
        return await this.classic([
          Operation.pathPaymentStrictSend({
            sendAsset: toAsset(this.config.ustry),
            sendAmount: toDecimal(bonds),
            destination: entry,
            destAsset: toAsset(this.config.usdc),
            destMin: toDecimal(d.outMin),
            path: classic.path,
          }),
        ]);
      } catch (error) {
        // Only a price refusal surely moved nothing; then the other route may be tried.
        if (!isPriceRefusal(error)) throw error;
        return null;
      }
    };

    const poolFirst = pool !== null && (classic === null || pool > classic.quote);
    if (!poolFirst) {
      const hash = await overClassic();
      if (hash !== null) return sold(hash);
    }
    const d = saleDecision(atLeast, pool);
    let reason: SaleMiss = best === null ? "noQuote" : "price";
    let failure: string | undefined;
    if (d.sell) {
      const state = { signed: false };
      try {
        const r = await this.invoke(
          cfg.pool,
          "swap",
          [addr(entry), u32(cfg.ustryIdx), u32(cfg.usdcIdx), u128(bonds), u128(d.outMin)],
          () => {
            state.signed = true;
          },
        );
        return await sold(r.hash);
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        const refused = isPoolPriceRefusal(error);
        if (refused || !state.signed || movedNothing(error)) {
          reason = refused ? "price" : "failed";
          const hash = poolFirst ? await overClassic() : null;
          if (hash !== null) return sold(hash);
        } else {
          // Not a price refusal: a send that failed in transit may still have landed.
          const left = await this.entryBondBalance().catch(() => null);
          reason = left !== null && left < held ? "unknown" : "failed";
        }
      }
    }
    const offer = saleOffer(bonds, (await this.saleRoutes(bonds)).best);
    await this.setHold("sale");
    return failure === undefined
      ? { sold: false, offer, reason }
      : { sold: false, offer, reason, error: failure };
  }

  /**
   * `Hold to sell at $X`: the explicit tap sells exactly the bonds the offer
   * was priced for, with $X as the minimum; it refuses when the entry
   * wallet holds fewer.
   */
  async sellNow(offer: SaleOffer): Promise<SaleResult> {
    if (offer.bonds <= 0n) throw new Error("The entry wallet holds no bonds. Nothing was sold.");
    return this.sell(offer.bonds, offer.atLeast);
  }

  /**
   * On unlock, before any sweep: a take-out whose sale did not run (the app
   * closed) sells now at the minimum its sheet showed, once its transfer has
   * landed. Null when nothing waits or the transfer is still pending.
   */
  async resumePendingSale(camp: string): Promise<SaleResult | null> {
    return this.queue.run(async () => {
      const pending = (await this.store.loadHold())?.pendingSale;
      if (pending === undefined) return null;
      const held = await this.entryBondBalance();
      const step = resumeStep(pending, held, await this.transferPending(camp, pending.bonds));
      if (step === "wait") return null;
      if (step === "drop") {
        // The transfer never landed, or the bonds were already sold or sent.
        await this.setHold("sale");
        return null;
      }
      return this.runSale(pending);
    });
  }

  /** Whether the take-out transfer of `bonds` is a pending signed entry that may still land. */
  private async transferPending(camp: string, bonds: bigint): Promise<boolean> {
    const entry = (await this.store.loadPending()).entry;
    if (entry === null) return false;
    const call = encode(calls.transfer(this.config.camp.ustry, camp, this.owner.entry, bonds));
    if (!sameCall(entry.call, call)) return false;
    const action = pendingAction(
      entry,
      (await this.chain.rpc.getLatestLedger()).sequence,
      Number(await this.chain.read(camp, "lms_next_leaf")),
    );
    return action === "resubmit";
  }

  /**
   * `Hold to sell at $X` for every bond in the entry wallet, from its live
   * balance (also bonds taken out in an earlier session): the better of the
   * classic route (mainnet) and the pool, less 0.5%. Null when the entry
   * wallet holds no bonds. Pass its `offer` to {@link sellNow}.
   */
  async entryBondOffer(): Promise<EntryBondOffer | null> {
    const bonds = await this.entryBondBalance();
    if (bonds === 0n) return null;
    const { best, unread } = await this.saleRoutes(bonds);
    return { offer: saleOffer(bonds, best), unread };
  }

  /**
   * `Move back into camp`: every bond in the entry wallet, from its live
   * balance, to the seed's own camp (`USTRY.transfer(entry, camp, all)`,
   * signed by the entry key; no owner signature). A pending sale ends, since
   * its bonds are gone; the exit hold ends when no USDC is left in the entry
   * wallet either. Refuses a camp the factory does not confirm as the
   * seed's own.
   */
  async moveBondsToCamp(camp: string): Promise<{ hash: string; bonds: bigint }> {
    return this.queue.run(async () => {
      if (!(await this.isOwnCamp(camp))) {
        throw new Error("Not this key's camp. Nothing was moved.");
      }
      const bonds = await this.entryBondBalance();
      if (bonds === 0n) throw new Error("The entry wallet holds no bonds. Nothing was moved.");
      const r = await this.invoke(this.config.camp.ustry, "transfer", [
        addr(this.owner.entry),
        addr(camp),
        i128(bonds),
      ]);
      const hold = await this.store.loadHold();
      if (hold !== null) {
        const acc = await this.account();
        const usdc = acc === null ? 0n : (trustlineBalance(acc, this.config.usdc) ?? 0n);
        await this.store.saveHold(usdc === 0n ? null : { since: hold.since, reason: hold.reason });
      }
      return { hash: r.hash, bonds };
    });
  }

  /**
   * What `Send to exchange` would move now and what stays, for the sheet
   * and the sign sheet: {@link sendToExchange} sends exactly `sent` (it
   * reads the balances again; a deposit in between is added). With `As XLM`
   * the USDC's XLM is quoted now; the send takes a fresh quote and pays the
   * exchange 98% of it.
   */
  async previewExchangeSend(asXlm: boolean): Promise<ExchangeSendPreview> {
    const acc = await this.account();
    const bonds = await this.entryBondBalance(acc);
    const keeps = acc === null ? 0n : minimumBalance(acc) + FEE_FLOAT;
    let sent: ExchangeSendAmounts;
    try {
      sent = exchangeSendAmounts(acc, this.config.usdc);
    } catch (error) {
      if (!(error instanceof NothingToSendError)) throw error;
      return {
        sent: { xlm: 0n, usdc: 0n },
        reaches: { xlm: 0n, usdc: 0n },
        stays: { xlm: acc === null ? 0n : acc.xlm, surplus: 0n, bonds },
        anything: false,
        route: true,
      };
    }
    const stays = { xlm: maxBig(acc === null ? 0n : acc.xlm - sent.xlm, keeps), bonds };
    if (!asXlm || sent.usdc === 0n) {
      const reaches = { xlm: sent.xlm, usdc: sent.usdc };
      return { sent, reaches, stays: { ...stays, surplus: 0n }, anything: true, route: true };
    }
    const paths = await this.chain.horizon
      .strictSendPaths(toAsset(this.config.usdc), toDecimal(sent.usdc), [Asset.native()])
      .call();
    const best = paths.records[0];
    const quoted = best === undefined ? 0n : toUnits(best.destination_amount);
    const converted = exchangeSendMin(quoted);
    return {
      sent,
      reaches: { xlm: sent.xlm + converted, usdc: 0n },
      stays: { ...stays, surplus: quoted - converted },
      anything: true,
      route: best !== undefined,
    };
  }

  /**
   * Checks an exchange destination (G, or M which carries its own ID) and
   * its memo, before anything moves. Throws the one-line refusal.
   */
  exchangeMemo(destination: string, memo: string, noMemo: boolean): ExchangeMemo {
    const d = destination.trim();
    const muxed = StrKey.isValidMed25519PublicKey(d);
    if (!muxed && !StrKey.isValidEd25519PublicKey(d)) {
      throw new Error("Not an exchange address (G… or M…). Nothing was sent.");
    }
    return parseExchangeMemo(memo, noMemo, muxed);
  }

  /**
   * {@link exchangeMemo} plus the SEP-29 check, before anything moves: a
   * memo-less send to an account that sets `config.memo_required` is
   * refused even when `My exchange gives no memo` was ticked.
   */
  async checkExchangeSend(
    destination: string,
    memo: string,
    noMemo: boolean,
  ): Promise<ExchangeMemo> {
    const parsed = this.exchangeMemo(destination, memo, noMemo);
    const d = destination.trim();
    const muxed = StrKey.isValidMed25519PublicKey(d);
    if (parsed.type === "none" && !muxed) {
      const account = await this.chain.horizon.loadAccount(d).catch(() => null);
      checkMemoRequired(parsed, muxed, memoRequiredFromData(account?.data_attr));
    }
    return parsed;
  }

  /** What a send from the entry wallet would move now (all USDC, XLM above reserve + float). */
  async exchangeSendAmounts(opts: { xlm?: boolean } = {}): Promise<ExchangeSendAmounts> {
    return exchangeSendAmounts(await this.account(), this.config.usdc, opts);
  }

  /**
   * One classic transaction from the entry wallet to an
   * exchange, available in every state. The memo is required unless
   * `noMemo` was ticked or the destination is an M address; it is never
   * truncated, and Horizon's SEP-29 check refuses a memo-less send to an
   * account that requires one. Everything the entry wallet may send goes:
   * all its USDC and, unless `xlm` is false, the XLM above its minimum
   * balance plus `FEE_FLOAT`. `As XLM` (default) converts the USDC in the
   * same transaction ({@link exchangeSendOperations}). Ends the exit hold
   * once the send has landed and nothing it held is left
   * ({@link sendEndsHold}). `paid` is what the exchange received.
   */
  async sendToExchange(p: {
    destination: string;
    memo: string;
    noMemo: boolean;
    asXlm: boolean;
    xlm?: boolean;
  }): Promise<{ hash: string; sent: ExchangeSendAmounts; paid: ExchangeSendAmounts }> {
    return this.queue.run(() => this.sendToExchangeNow(p));
  }

  private async sendToExchangeNow(p: {
    destination: string;
    memo: string;
    noMemo: boolean;
    asXlm: boolean;
    xlm?: boolean;
  }): Promise<{ hash: string; sent: ExchangeSendAmounts; paid: ExchangeSendAmounts }> {
    const destination = p.destination.trim();
    const memo = await this.checkExchangeSend(destination, p.memo, p.noMemo);
    const send = async () => {
      const sent = await this.exchangeSendAmounts(p.xlm === undefined ? {} : { xlm: p.xlm });
      const route = p.asXlm && sent.usdc > 0n ? await this.xlmRoute(sent.usdc) : null;
      const usdc = toAsset(this.config.usdc);
      const ops = exchangeSendOperations(this.owner.entry, destination, sent, usdc, route);
      const hash = await this.classic(ops, toSdkMemo(memo)).catch((error: unknown) => {
        if (error instanceof MaybeLandedError) {
          this.unanswered = { hash: error.hash, xlmSent: p.xlm !== false };
        }
        throw error;
      });
      const paid = route === null ? sent : { xlm: sent.xlm + route.destMin, usdc: 0n };
      return { hash, sent, paid };
    };
    let done: Awaited<ReturnType<typeof send>>;
    try {
      done = await send();
    } catch (error) {
      // A refusal moved nothing: once more, on fresh balances and a fresh quote.
      // Anything else may have landed and is never sent again.
      if (!p.asXlm || !(error instanceof StellarRefusal)) throw error;
      done = await send();
    }
    await this.settleSend(p.xlm !== false);
    return done;
  }

  /**
   * Ends the exit hold after a landed send, by {@link sendEndsHold}. The
   * send is done whatever happens here: when the entry wallet cannot be
   * read, the hold stays and nothing is thrown.
   */
  private async settleSend(xlmSent: boolean): Promise<void> {
    try {
      const hold = await this.store.loadHold();
      if (hold === null) return;
      const left = await this.account();
      const ends = sendEndsHold({
        usdcLeft: left === null ? 0n : (trustlineBalance(left, this.config.usdc) ?? 0n),
        bondsLeft: await this.entryBondBalance(left),
        xlmSent,
        saleWaiting: hold.pendingSale !== undefined,
      });
      if (ends) await this.store.saveHold(null);
    } catch {
      // Held for longer than needed; `Move into camp` or the next send ends it.
    }
  }

  /** The USDC -> XLM route of an exchange send, its minimum 2% under a fresh, checked quote. */
  private async xlmRoute(usdc: bigint): Promise<{ destMin: bigint; path: Asset[] }> {
    const paths = await this.chain.horizon
      .strictSendPaths(toAsset(this.config.usdc), toDecimal(usdc), [Asset.native()])
      .call();
    const best = paths.records[0];
    if (!best) throw new Error("No route from USDC to XLM right now. Nothing was sent.");
    const quoted = toUnits(best.destination_amount);
    await this.checkXlmPrice(quoted, usdc);
    return { destMin: exchangeSendMin(quoted), path: pathAssets(best.path) };
  }
}

/**
 * The operations of a send to an exchange, in one transaction. With `route`,
 * the USDC first becomes at least `route.destMin` XLM in the entry wallet
 * itself, and the exchange gets one plain payment: that much and the XLM of
 * `amounts`. Without it, the exchange gets a USDC payment and an XLM one.
 */
export function exchangeSendOperations(
  entry: string,
  destination: string,
  amounts: ExchangeSendAmounts,
  usdc: Asset,
  route: { destMin: bigint; path: Asset[] } | null,
): xdr.Operation[] {
  const ops: xdr.Operation[] = [];
  let xlm = amounts.xlm;
  if (amounts.usdc > 0n) {
    if (route === null) {
      ops.push(Operation.payment({ destination, asset: usdc, amount: toDecimal(amounts.usdc) }));
    } else {
      ops.push(
        Operation.pathPaymentStrictSend({
          sendAsset: usdc,
          sendAmount: toDecimal(amounts.usdc),
          destination: entry,
          destAsset: Asset.native(),
          destMin: toDecimal(route.destMin),
          path: route.path,
        }),
      );
      xlm += route.destMin;
    }
  }
  if (xlm > 0n) {
    ops.push(Operation.payment({ destination, asset: Asset.native(), amount: toDecimal(xlm) }));
  }
  return ops;
}

/** The SDK memo for a parsed exchange memo. */
export function toSdkMemo(memo: ExchangeMemo): Memo | undefined {
  if (memo.type === "none") return undefined;
  return memo.type === "id" ? Memo.id(memo.value) : Memo.text(memo.value);
}

/**
 * Whether a Soroban transaction that was signed and then failed surely moved
 * nothing: it failed on the ledger, or the server refused to take it. A
 * timeout or a dropped connection says nothing, so it does not count.
 */
function movedNothing(error: unknown): boolean {
  return (
    error instanceof TransactionFailedError ||
    error instanceof TransactionTimeError ||
    (error instanceof Error && error.message.startsWith("send failed (ERROR)"))
  );
}

/** The pool's `OutMinNotSatisfied` (Aquarius pool error 2006): the price moved below `out_min`. */
export const POOL_OUT_MIN_ERROR = 2006;

/**
 * Whether a pool swap failed only because the pool refused the price with
 * {@link POOL_OUT_MIN_ERROR}: in its simulation, or on chain when the price
 * moved between the simulation and the ledger (the failed transaction's
 * innermost contract error is 2006). Nothing moved; a failed transaction
 * spent only its fee. Any other error is not counted.
 */
export function isPoolPriceRefusal(error: unknown): boolean {
  if (error instanceof TransactionFailedError) {
    return error.contractCodes[0] === POOL_OUT_MIN_ERROR;
  }
  if (!(error instanceof Error)) return false;
  return new RegExp(`Error\\(Contract, #${String(POOL_OUT_MIN_ERROR)}\\)`).test(error.message);
}
