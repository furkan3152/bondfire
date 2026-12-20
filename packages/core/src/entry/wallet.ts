/**
 * The entry wallet's chain I/O (decisions 14, 27, 28): trustlines,
 * convert-and-sweep, owner calls under rule 0 paid by the entry account,
 * take-out into the entry account and sends to an exchange. Every decision
 * is taken by the pure rules of this folder; this class only reads the
 * chain, builds the transactions those rules describe and submits them.
 */
import {
  Account,
  AccountRequiresMemoError,
  Asset,
  BASE_FEE,
  Memo,
  Operation,
  StrKey,
  TransactionBuilder,
  inspectAuthEntry,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

import { countInvocations, signVaultEntry } from "../auth.ts";
import {
  OWNER_AUTH_LEDGERS,
  SimulationError,
  calls,
  diagnosticCodes,
  type CampConfig,
  type ContractCall,
} from "../camp.ts";
import { assembleWithMargin, type Chain, type SorobanResult, type TxSigner } from "../chain.ts";
import { mlDsaKeyHash } from "../keys.ts";
import { signatureLeaf } from "../lms.ts";
import { readMainnetNav } from "../nav.ts";
import { addr, bytes, i128, u128, u32 } from "../scval.ts";
import { fundingMinimum, type EntryNetwork } from "./funding.ts";
import {
  exitHoldActive,
  holdEvidenceFromOperations,
  resumeStep,
  type HoldEvidence,
  type PendingSale,
} from "./hold.ts";
import { pendingAction, sameCall } from "./leaf.ts";
import {
  MemoError,
  checkMemoRequired,
  memoRequiredFromData,
  parseExchangeMemo,
  type ExchangeMemo,
} from "./memo.ts";
import { freshNav, type NavReading } from "./nav.ts";
import {
  checkOwnerAuth,
  runOwnerCall,
  type EncodedCall,
  type OwnerCallResult,
} from "./owner-flow.ts";
import { ownerPreflight, type TrustAsset } from "./preflight.ts";
import { SerialQueue } from "./queue.ts";
import { StellarRefusal, isPriceRefusal, type ResultCodes } from "./refusal.ts";
import {
  FEE_FLOAT,
  SWEEP_FEE_ALLOWANCE,
  availableXlm,
  entryAccountFromHorizon,
  spendableXlm,
  trustlineBalance,
  type EntryAccount,
} from "./reserve.ts";
import {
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
  type SaleOffer,
  type TakeOutPlan,
} from "./takeout.ts";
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

/** The entry wallet's sale of taken-out USTRY. */
export type SaleResult =
  | { sold: true; hash: string; usdc: bigint; minimum: bigint }
  /** Kept as USTRY; `offer` is the `Sell now at $X?` offer (null without a quote). */
  | { sold: false; offer: SaleOffer | null };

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
const pathAssets = (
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

export class EntryWallet {
  /** Every money operation runs alone (sweep, take-out, sale, send, owner call). */
  private readonly queue = new SerialQueue();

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
      const acc = await this.chain.horizon.loadAccount(id);
      return entryAccountFromHorizon(acc);
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 404 || (error as { name?: string }).name === "NotFoundError") return null;
      throw error;
    }
  }

  /** A classic transaction from the entry account; Horizon runs the SEP-29 check on submit. */
  private async classic(ops: xdr.Operation[], memo?: Memo): Promise<string> {
    const account = await this.chain.horizon.loadAccount(this.owner.entry);
    const b = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.chain.network.passphrase,
    }).setTimeout(120);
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
      if (codes) throw new StellarRefusal(codes, { cause: error });
      throw error;
    }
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

  /** The camp address the factory gives the owner's keys. */
  async predictedCamp(): Promise<string> {
    return (await this.chain.read(this.config.camp.factory, "predict_address", [
      bytes(mlDsaKeyHash(this.owner.mldsaPublicKey)),
      bytes(this.owner.lmsPublicKey),
      bytes(this.owner.salt),
    ])) as string;
  }

  /** The camp is the seed's own and the factory registered it (`is_vault`). */
  async isOwnCamp(camp: string): Promise<boolean> {
    if (camp !== (await this.predictedCamp())) return false;
    return (await this.chain.read(this.config.camp.factory, "is_vault", [addr(camp)])) === true;
  }

  /** The entry account's recent history as hold evidence; null when Horizon cannot be read. */
  async holdEvidence(camp: string): Promise<HoldEvidence | null> {
    try {
      const page = await this.chain.horizon
        .operations()
        .forAccount(this.owner.entry)
        .order("desc")
        .limit(200)
        .call();
      return holdEvidenceFromOperations(page.records, this.owner.entry, camp);
    } catch (error) {
      if ((error as { response?: { status?: number } }).response?.status === 404) {
        return { lastCampOut: null, lastSweepIn: null, lastSendOut: null };
      }
      return null;
    }
  }

  /** Whether conversion and sweep are held for a take-out. */
  async held(camp: string): Promise<boolean> {
    return exitHoldActive(await this.store.loadHold(), await this.holdEvidence(camp));
  }

  /**
   * The NAV when the feed answers with a fresh reading (decision 20), which
   * is then kept as the last good NAV; null when it is unavailable.
   */
  private async currentNav(): Promise<bigint | null> {
    let nav: bigint | null;
    try {
      nav = freshNav(await (this.config.readNav ?? readMainnetNav)(), nowSeconds());
    } catch {
      return null;
    }
    if (nav !== null) await this.store.saveLastNav(nav);
    return nav;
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

  private async sweepInputs(camp: string, explicit: boolean): Promise<SweepInputs | null> {
    const acc = await this.account();
    if (acc === null) return null;
    return {
      network: this.config.network,
      cap: this.cap,
      held: explicit ? false : await this.held(camp),
      nextLeaf: Number(await this.chain.read(camp, "lms_next_leaf")),
      ownCamp: await this.isOwnCamp(camp),
      campValue: await this.campValue(camp),
      entryUsdc: trustlineBalance(acc, this.config.usdc) ?? 0n,
      spendableXlm: spendableXlm(acc, SWEEP_FEE_ALLOWANCE),
    };
  }

  /**
   * Converts XLM to USDC for the room under the cap and sweeps USDC into the
   * camp. `confirmed` is the user's explicit `Move $X into camp` with its $X:
   * no conversion runs, at most $X moves, and the exit hold ends once that
   * sweep has landed.
   */
  async convertAndSweep(camp: string, confirmed: bigint | null = null): Promise<SweepResult> {
    return this.queue.run(() => this.convertAndSweepNow(camp, confirmed));
  }

  private async convertAndSweepNow(camp: string, confirmed: bigint | null): Promise<SweepResult> {
    const before = await this.sweepInputs(camp, confirmed !== null);
    if (before === null) return { convert: null, sweep: null, skipped: "nothingToMove" };

    let convert: string | null = null;
    let skipped: SweepResult["skipped"] = null;
    if (confirmed === null) {
      const target = conversionTarget(before);
      if (typeof target === "bigint") {
        convert = await this.convert(target, before.spendableXlm);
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
      spendableXlm: spendableXlm(acc, SWEEP_FEE_ALLOWANCE),
    };
    const forFees = maxBig(availableXlm(acc) - FEE_FLOAT, 0n);
    const plan =
      confirmed === null
        ? planSweep(after, forFees, SWEEP_FEE_ALLOWANCE)
        : planConfirmedSweep(after, confirmed, forFees, SWEEP_FEE_ALLOWANCE);
    if (typeof plan === "string") return { convert, sweep: null, skipped: skipped ?? plan };
    // A take-out may have set the hold since the inputs were read.
    if (confirmed === null && (await this.held(camp))) {
      return { convert, sweep: null, skipped: "held" };
    }
    const result = await this.chain.invokeWith(this.signer, this.config.camp.usdc, "transfer", [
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
  private async convert(targetUsdc: bigint, spendable: bigint): Promise<string | null> {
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
    const plan = planConversion(sendXlm, toUnits(best.destination_amount));
    if (plan === null) return null;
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
   * pre-flight before any leaf and the pending-entry resubmission of SPEC 3.8.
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

  private async ownerCallNow(
    camp: string,
    call: ContractCall,
    needs: readonly TrustAsset[] = [],
    onSigned?: () => Promise<void>,
  ): Promise<OwnerCallResult<SorobanResult>> {
    const chain = this.chain;
    const payer = this.feePayer;
    const source = payer.publicKey();
    const passphrase = chain.network.passphrase;
    const cfg = this.config.camp;
    let rpcAccount: Account | null = null;
    const build = (c: EncodedCall, auth?: xdr.SorobanAuthorizationEntry[]): Transaction => {
      if (rpcAccount === null) throw new Error("account not loaded");
      return new TransactionBuilder(
        new Account(rpcAccount.accountId(), rpcAccount.sequenceNumber()),
        { fee: BASE_FEE, networkPassphrase: passphrase },
      )
        .addOperation(
          Operation.invokeContractFunction({
            contract: c.contract,
            function: c.method,
            args: c.args.map((a) => xdr.ScVal.fromXdr(a, "base64")),
            ...(auth === undefined ? {} : { auth }),
          }),
        )
        .setTimeout(120)
        .build();
    };
    const loadAccount = async () => {
      rpcAccount = await chain.rpc.getAccount(source);
    };

    return runOwnerCall<xdr.SorobanAuthorizationEntry[], SorobanResult>(
      {
        record: async (c) => {
          await loadAccount();
          const sim = await chain.rpc.simulateTransaction(build(c));
          if (rpc.Api.isSimulationError(sim)) {
            throw new SimulationError(sim.error, diagnosticCodes(sim.events));
          }
          const recorded = sim.result?.auth ?? [];
          // One leaf signs one digest: refused here, before a leaf is reserved.
          checkOwnerAuth(
            recorded.map((e) => inspectAuthEntry(e).address),
            camp,
          );
          return { fee: BigInt(sim.minResourceFee) + BigInt(BASE_FEE), recorded };
        },
        preflight: async (fee) =>
          ownerPreflight(
            await this.accountOf(source),
            fee,
            0,
            needs,
            source === this.owner.entry ? undefined : await this.account(),
          ),
        mark: async () => Number(await chain.read(camp, "lms_next_leaf")),
        latestLedger: async () => (await chain.rpc.getLatestLedger()).sequence,
        sign: async (entries, leaf) => {
          const latest = (await chain.rpc.getLatestLedger()).sequence;
          const expiration = latest + OWNER_AUTH_LEDGERS;
          const signed: xdr.SorobanAuthorizationEntry[] = [];
          for (const entry of entries) {
            const info = inspectAuthEntry(entry);
            if (info.address === null) {
              signed.push(entry);
              continue;
            }
            if (info.address !== camp)
              throw new Error(`the call needs a signature from ${info.address}`);
            signed.push(
              await signVaultEntry(entry, {
                networkPassphrase: passphrase,
                expirationLedger: expiration,
                ruleIds: new Array<number>(countInvocations(entry.rootInvocation)).fill(0),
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
              }),
            );
          }
          return { auth: signed.map((e) => e.toXdr("base64")), expiration };
        },
        submit: async (c, auth) => {
          await loadAccount();
          const tx = build(
            c,
            auth.map((a) => xdr.SorobanAuthorizationEntry.fromXdr(a, "base64")),
          );
          const enforced = await chain.rpc.simulateTransaction(tx);
          if (rpc.Api.isSimulationError(enforced)) {
            throw new SimulationError(enforced.error, diagnosticCodes(enforced.events));
          }
          const prepared = assembleWithMargin(tx, enforced);
          return chain.send(await payer.signTransaction(prepared));
        },
        random: () => {
          const r = new Uint32Array(1);
          crypto.getRandomValues(r);
          return (r[0] ?? 0) % 12;
        },
        confirmReuse: this.confirmReuse,
      },
      this.store,
      encode(call),
      onSigned,
    );
  }

  /** NAV for the sale minimum: the RedStone feed on mainnet; none on testnet (SPEC 3.2, 28). */
  private async saleNav(): Promise<bigint | null> {
    if (this.config.network === "testnet") return null;
    return this.currentNav();
  }

  /** The pool's quote for selling `bonds` USTRY to USDC; null if it cannot be read. */
  private async poolSaleQuote(bonds: bigint): Promise<bigint | null> {
    const cfg = this.config.camp;
    try {
      return (await this.chain.read(cfg.pool, "estimate_swap", [
        u32(cfg.ustryIdx),
        u32(cfg.usdcIdx),
        u128(bonds),
      ])) as bigint;
    } catch {
      return null;
    }
  }

  /** The classic DEX route USTRY -> USDC (mainnet only), with its quote; null without one. */
  private async classicSaleRoute(bonds: bigint): Promise<{ quote: bigint; path: Asset[] } | null> {
    if (this.config.ustry === null) return null;
    try {
      const paths = await this.chain.horizon
        .strictSendPaths(toAsset(this.config.ustry), toDecimal(bonds), [toAsset(this.config.usdc)])
        .call();
      const best = paths.records[0];
      return best === undefined
        ? null
        : { quote: toUnits(best.destination_amount), path: pathAssets(best.path) };
    } catch {
      return null;
    }
  }

  private async tokenBalance(token: string, holder: string): Promise<bigint> {
    return (await this.chain.read(token, "balance", [addr(holder)])) as bigint;
  }

  /**
   * The `Take out` sheet's plan: everything the camp holds as USTRY and
   * USDC fuel, and with `As USDC` the sale minimum
   * max(NAV x 0.995, quote x 0.995) (testnet: quote x 0.995). The sheet
   * shows this plan and {@link takeOut} executes exactly it.
   */
  async quoteTakeOut(camp: string, asUsdc: boolean): Promise<TakeOutPlan> {
    const cfg = this.config.camp;
    const bonds = await this.tokenBalance(cfg.ustry, camp);
    const fuel = await this.tokenBalance(cfg.usdc, camp);
    let quote: bigint | null = null;
    let nav: bigint | null = null;
    if (asUsdc && bonds > 0n) {
      const classic = await this.classicSaleRoute(bonds);
      quote = bestQuote(classic?.quote ?? null, await this.poolSaleQuote(bonds));
      nav = await this.saleNav();
    }
    return planTakeOut({
      bonds,
      fuel,
      asUsdc,
      minimum: saleMinimum(this.config.network, bonds, quote, nav),
    });
  }

  /** Persists the exit hold, keeping a pending sale unless `pendingSale` replaces it. */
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
   * Take out what `plan` shows (decision 28): USTRY and USDC fuel from the
   * camp to the entry account, one rule-0 signature each, then with
   * `As USDC` the sale at or above the minimum the sheet showed. The exit
   * hold is set after each signature and before its submit, so the money
   * is never swept back.
   */
  async takeOut(camp: string, plan: TakeOutPlan): Promise<TakeOutResult> {
    return this.queue.run(() => this.takeOutNow(camp, plan));
  }

  private async takeOutNow(camp: string, plan: TakeOutPlan): Promise<TakeOutResult> {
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
            baseline: await this.tokenBalance(cfg.ustry, entry),
          }
        : undefined;
      const r = await this.ownerCallNow(camp, signed.bonds, needs, () =>
        this.setHold("takeout", pending),
      );
      bondsOut = r.result.hash;
      if (pending !== undefined) sale = await this.runSale(pending);
    }
    if (signed.fuel !== null) {
      const r = await this.ownerCallNow(camp, signed.fuel, usdcLine, () => this.setHold("takeout"));
      fuelOut = r.result.hash;
    }
    return { bondsOut, fuelOut, sale };
  }

  /** Runs a pending sale; without a signed minimum it only offers the current price. */
  private async runSale(p: PendingSale): Promise<SaleResult> {
    if (p.atLeast === null) {
      const offer = saleOffer(p.bonds, await this.poolSaleQuote(p.bonds));
      await this.setHold("sale");
      return { sold: false, offer };
    }
    return this.sellNowAt(p.bonds, p.atLeast);
  }

  /**
   * Sells `bonds` USTRY in the entry wallet for at least `atLeast` USDC:
   * the classic strict-send route first (mainnet), then the pool from the
   * entry account. Both use `atLeast` as the minimum; below it nothing is
   * sold and the USTRY is kept with a `Sell now at $X?` offer for the same
   * bonds. A classic failure other than a price refusal may have landed, so
   * it is thrown and the pool is not tried.
   */
  async sell(bonds: bigint, atLeast: bigint): Promise<SaleResult> {
    return this.queue.run(() => this.sellNowAt(bonds, atLeast));
  }

  private async sellNowAt(bonds: bigint, atLeast: bigint): Promise<SaleResult> {
    const cfg = this.config.camp;
    const entry = this.owner.entry;
    if ((await this.tokenBalance(cfg.ustry, entry)) < bonds) {
      throw new Error("The entry wallet holds less USTRY than this sale. Nothing was sold.");
    }
    const before = await this.tokenBalance(cfg.usdc, entry);
    const sold = async (hash: string): Promise<SaleResult> => {
      await this.setHold("sale");
      const usdc = (await this.tokenBalance(cfg.usdc, entry)) - before;
      return { sold: true, hash, usdc: maxBig(usdc, 0n), minimum: atLeast };
    };

    const classic = await this.classicSaleRoute(bonds);
    if (classic !== null && this.config.ustry !== null) {
      const d = saleDecision(atLeast, classic.quote);
      if (d.sell) {
        let hash: string | null = null;
        try {
          hash = await this.classic([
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
          // Only a price refusal surely moved nothing; then the pool route is tried.
          if (!isPriceRefusal(error)) throw error;
        }
        if (hash !== null) return sold(hash);
      }
    }

    const d = saleDecision(atLeast, await this.poolSaleQuote(bonds));
    if (d.sell) {
      try {
        const r = await this.chain.invokeWith(this.signer, cfg.pool, "swap", [
          addr(entry),
          u32(cfg.ustryIdx),
          u32(cfg.usdcIdx),
          u128(bonds),
          u128(d.outMin),
        ]);
        return await sold(r.hash);
      } catch {
        // The pool's out_min refused the price; the USTRY stays in the entry wallet.
      }
    }
    const offer = saleOffer(bonds, await this.poolSaleQuote(bonds));
    await this.setHold("sale");
    return { sold: false, offer };
  }

  /**
   * `Sell now at $X?`: the explicit tap sells exactly the bonds the offer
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
      const cfg = this.config.camp;
      const held = await this.tokenBalance(cfg.ustry, this.owner.entry);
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
   * One classic transaction from the entry wallet to an exchange (decision
   * 28, I19), available in every state. The memo is required unless
   * `noMemo` was ticked or the destination is an M address; it is never
   * truncated, and Horizon's SEP-29 check refuses a memo-less send to an
   * account that requires one. Everything the entry wallet may send goes:
   * all its USDC and, unless `xlm` is false, the XLM above its minimum
   * balance plus `FEE_FLOAT`. `As XLM` (default) turns the USDC into XLM in
   * the same transaction. Ends the exit hold once the send has landed and
   * nothing it held is left ({@link sendEndsHold}).
   */
  async sendToExchange(p: {
    destination: string;
    memo: string;
    noMemo: boolean;
    asXlm: boolean;
    xlm?: boolean;
  }): Promise<{ hash: string; sent: ExchangeSendAmounts }> {
    return this.queue.run(() => this.sendToExchangeNow(p));
  }

  private async sendToExchangeNow(p: {
    destination: string;
    memo: string;
    noMemo: boolean;
    asXlm: boolean;
    xlm?: boolean;
  }): Promise<{ hash: string; sent: ExchangeSendAmounts }> {
    const destination = p.destination.trim();
    const memo = await this.checkExchangeSend(destination, p.memo, p.noMemo);
    const amounts = await this.exchangeSendAmounts(p.xlm === undefined ? {} : { xlm: p.xlm });
    const usdcAsset = toAsset(this.config.usdc);
    let hash: string | null = null;
    if (!p.asXlm || amounts.usdc === 0n) {
      hash = await this.classic(
        exchangeSendOperations(destination, amounts, usdcAsset, null),
        toSdkMemo(memo),
      );
    } else {
      // A fresh quote for each attempt; the minimum is 2% under it. Two attempts.
      let last: unknown = null;
      for (let attempt = 0; attempt < 2 && hash === null; attempt++) {
        const paths = await this.chain.horizon
          .strictSendPaths(usdcAsset, toDecimal(amounts.usdc), [Asset.native()])
          .call();
        const best = paths.records[0];
        if (!best) throw new Error("No route from USDC to XLM right now. Nothing was sent.");
        const route = {
          destMin: exchangeSendMin(toUnits(best.destination_amount)),
          path: pathAssets(best.path),
        };
        try {
          hash = await this.classic(
            exchangeSendOperations(destination, amounts, usdcAsset, route),
            toSdkMemo(memo),
          );
        } catch (error) {
          if (error instanceof MemoError) throw error;
          last = error;
        }
      }
      if (hash === null) throw last instanceof Error ? last : new Error(String(last));
    }
    const left = await this.account();
    const hold = await this.store.loadHold();
    if (
      sendEndsHold({
        usdcLeft: left === null ? 0n : (trustlineBalance(left, this.config.usdc) ?? 0n),
        xlmSent: p.xlm !== false,
        saleWaiting: hold?.pendingSale !== undefined,
      })
    ) {
      await this.store.saveHold(null);
    }
    return { hash, sent: amounts };
  }
}

/**
 * The operations of a send to an exchange: with `route`, the USDC becomes
 * XLM through a strict-send path payment with `route.destMin`; without it,
 * USDC is paid as USDC. XLM is a plain payment.
 */
export function exchangeSendOperations(
  destination: string,
  amounts: ExchangeSendAmounts,
  usdc: Asset,
  route: { destMin: bigint; path: Asset[] } | null,
): xdr.Operation[] {
  const ops: xdr.Operation[] = [];
  if (amounts.usdc > 0n) {
    ops.push(
      route === null
        ? Operation.payment({ destination, asset: usdc, amount: toDecimal(amounts.usdc) })
        : Operation.pathPaymentStrictSend({
            sendAsset: usdc,
            sendAmount: toDecimal(amounts.usdc),
            destination,
            destAsset: Asset.native(),
            destMin: toDecimal(route.destMin),
            path: route.path,
          }),
    );
  }
  if (amounts.xlm > 0n) {
    ops.push(
      Operation.payment({ destination, asset: Asset.native(), amount: toDecimal(amounts.xlm) }),
    );
  }
  return ops;
}

/** The SDK memo for a parsed exchange memo. */
export function toSdkMemo(memo: ExchangeMemo): Memo | undefined {
  if (memo.type === "none") return undefined;
  return memo.type === "id" ? Memo.id(memo.value) : Memo.text(memo.value);
}
