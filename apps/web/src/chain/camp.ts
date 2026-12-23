/**
 * Everything the owner app reads from and sends to Stellar. Owner actions
 * are paid by the entry wallet (decision 14); camp actions are signed under
 * rule 0 with both post-quantum keys from the key worker.
 */
import {
  Contract,
  Keypair,
  MuxedAccount,
  StrKey,
  TransactionBuilder,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  Chain,
  EntryWallet,
  NETWORKS,
  addr,
  calls,
  freshNav,
  fromHex,
  mlDsaKeyHash,
  measuredPace,
  passCeiling,
  popMessage,
  readBuyHistory,
  readMainnetNav,
  readPass,
  sendDeploy,
  u32,
  LEDGERS_PER_DAY,
  LEDGER_SECONDS,
  type BuyHistory,
  type CampConfig,
  type ContractCall,
  type DeployProofs,
  type EntryBondOffer,
  type ExchangeSendAmounts,
  type ExchangeSendPreview,
  type PassCeiling,
  type PassView,
  type PendingOwnerCall,
  type Plan,
  type PlanBuy,
  type SaleOffer,
  type SaleResult,
  type SorobanResult,
  type SweepResult,
  type TakeOutPlan,
  type TakeOutResult,
  type TakeOutStep,
  type TxSigner,
} from "@bondfire/core";

import { DEPLOYMENT, IS_TESTNET, NETWORK, PRACTICE } from "../env.ts";
import { UNIT, type CampView, type KeeperPass } from "./constants.ts";
import { entryStore, setCampAddress } from "../store/secure.ts";
import {
  PoolPriceUnknown,
  PracticeFailure,
  PracticeRefusal,
  readPoolTarget,
  refusalCode,
} from "../ui/practice.ts";
import type { KeyWorker } from "../worker/client.ts";
import type { OwnerPublicInfo } from "../worker/protocol.ts";

/** How long a measured ledger pace is used before it is measured again. */
const PACE_TTL_MS = 60 * 60_000;

export const campConfig: CampConfig = {
  factory: DEPLOYMENT.contracts.factory,
  mldsaVerifier: DEPLOYMENT.contracts.mldsaVerifier,
  lmsVerifier: DEPLOYMENT.contracts.lmsVerifier,
  pool: DEPLOYMENT.pool.address,
  usdc: DEPLOYMENT.assets.usdc,
  ustry: DEPLOYMENT.assets.ustry,
  usdcIdx: DEPLOYMENT.pool.usdcIdx,
  ustryIdx: DEPLOYMENT.pool.ustryIdx,
};

export class CampChain {
  readonly chain = new Chain(NETWORKS[NETWORK]);
  readonly entry: TxSigner;
  /** The entry wallet's rules and chain I/O (packages/core/src/entry). */
  readonly wallet: EntryWallet;
  /** The entry account has been seen on chain (accounts are never removed by this app). */
  private entrySeen = false;
  /** The camp's contract instance has been seen on chain. */
  private campSeen = false;
  /** The last measured ledger pace ({@link pace}). */
  private paceRead: { pace: number; at: number } | null = null;
  /** The proofs of possession signed for a camp in this session ({@link deploy}). */
  private proofs: { camp: string; pop: DeployProofs } | null = null;

  constructor(
    readonly worker: KeyWorker,
    readonly owner: OwnerPublicInfo,
    /** Asks the owner about a network fee over core's `FEE_LIMIT`. */
    confirmFee?: (fee: bigint) => Promise<boolean>,
  ) {
    const passphrase = this.chain.network.passphrase;
    this.entry = {
      publicKey: () => owner.entry,
      signTransaction: async (tx) =>
        TransactionBuilder.fromXdr(
          await worker.signTx(tx.toXdr(), passphrase),
          passphrase,
        ) as Transaction,
    };
    const ustryIssuer = DEPLOYMENT.assets.ustryIssuer;
    if (!IS_TESTNET && ustryIssuer === undefined) {
      throw new Error("the mainnet deployment record has no USTRY issuer");
    }
    this.wallet = new EntryWallet(
      this.chain,
      {
        network: NETWORK,
        camp: campConfig,
        usdc: { code: "USDC", issuer: DEPLOYMENT.assets.usdcIssuer },
        // Null on the practice site, whose bond is a contract token without a trustline.
        ustry:
          ustryIssuer === undefined
            ? null
            : { code: DEPLOYMENT.assets.ustryCode ?? "USTRY", issuer: ustryIssuer },
        // Play money on the practice site, whose network's fees pass the limit on ordinary days.
        ...(PRACTICE || confirmFee === undefined ? {} : { confirmFee }),
      },
      this.entry,
      owner,
      (digest, leaf) => worker.signDigest(digest, leaf),
      entryStore(NETWORK, owner.entry),
    );
  }

  /** The camp address of these keys (known before deploy), computed here and compared with the factory's. */
  campAddress(): Promise<string> {
    return this.wallet.predictedCamp();
  }

  async read(camp: string): Promise<CampView> {
    const ledger = (await this.chain.rpc.getLatestLedger()).sequence;
    // The network's time, not the device clock, so a pass's dates do not move with the clock.
    const ledgerAt = (await this.chain.networkNow()) * 1000;
    // Horizon alone failing hides only the entry wallet, not the camp (its reads go to the RPC).
    const entry = await this.entryBalances().catch((): CampView["entry"] => ({
      exists: this.entrySeen,
      read: false,
      xlm: 0n,
      usdc: null,
      ustry: null,
    }));
    const campExists = await this.exists(camp);
    let fuel = 0n;
    let bonds = 0n;
    let keeper: KeeperPass | null = null;
    let planBuys: PlanBuy[] = [];
    let history: BuyHistory | null = null;
    let nextLeaf = 0;
    let buys = 0;
    let lastBuyLedger = 0;
    if (campExists) {
      fuel = (await this.chain.read(campConfig.usdc, "balance", [addr(camp)])) as bigint;
      bonds = (await this.chain.read(campConfig.ustry, "balance", [addr(camp)])) as bigint;
      nextLeaf = Number(await this.chain.read(camp, "lms_next_leaf"));
      const k = await readPass(this.chain, camp, DEPLOYMENT.contracts.swapGuard, ledger);
      if (k) {
        keeper = {
          amount: k.amount,
          buys: k.buys,
          period: k.period,
          maxPrice: k.maxPrice,
          validUntil: k.validUntil,
          agentKeyHash: k.agentKeyHash,
          notBefore: k.notBefore,
          state: k.state,
        };
        const data = (await this.chain.read(
          DEPLOYMENT.contracts.spendingLimit,
          "get_spending_limit_data",
          [u32(k.payRule), addr(camp)],
        )) as { spending_history: { amount: bigint; ledger_sequence: number }[] };
        planBuys = data.spending_history.map((e) => ({
          amount: e.amount,
          ledger: e.ledger_sequence,
        }));
      }
      const stats = await this.guardStats(camp);
      buys = stats.buys;
      lastBuyLedger = stats.lastBuyLedger;
      // Unreadable: the camp still shows, and the pass sheet signs nothing.
      history = await this.buyHistory(camp, k).catch(() => null);
    }
    // The exit hold: a held sack is never swept (decision 27). Unknown counts as held.
    const held = campExists ? await this.wallet.held(camp).catch(() => true) : false;
    // Shown as "NAV unavailable" when the read fails or is stale, never as 0 (decision 20).
    const nav: CampView["nav"] = await this.readNav().then(
      (n) => (freshNav(n, Math.floor(Date.now() / 1000)) === null ? null : n),
      () => null,
    );
    const reserves = (await this.chain.read(campConfig.pool, "get_reserves")) as bigint[];
    const ru = reserves[campConfig.usdcIdx] ?? 0n;
    const rb = reserves[campConfig.ustryIdx] ?? 0n;
    return {
      ledger,
      ledgerAt,
      pace: await this.pace(ledger),
      entry,
      camp,
      campExists,
      fuel,
      bonds,
      keeper,
      planBuys,
      history,
      nextLeaf,
      buys,
      lastBuyLedger,
      nav,
      poolPrice: rb > 0n ? (ru * UNIT) / rb : null,
      held,
      readAt: Date.now(),
    };
  }

  /** The NAV feed is on mainnet: through this chain there, through the default server from testnet. */
  private readNav() {
    return IS_TESTNET ? readMainnetNav() : readMainnetNav(this.chain);
  }

  /**
   * Seconds per ledger over the last day before `latest`, measured once an
   * hour; the contracts' 5 s while Horizon does not say ({@link measuredPace}
   * also refuses an implausible reading).
   */
  private async pace(latest: number): Promise<number> {
    if (this.paceRead !== null && Date.now() - this.paceRead.at < PACE_TTL_MS) {
      return this.paceRead.pace;
    }
    try {
      // The SDK types a single-ledger call as a page; Horizon returns one ledger record.
      const closed = async (seq: number) => {
        const r = (await this.chain.horizon.ledgers().ledger(seq).call()) as unknown as {
          closed_at: string;
        };
        return Date.parse(r.closed_at);
      };
      // A few ledgers back: Horizon can be behind the RPC server.
      const to = latest - 10;
      const from = to - LEDGERS_PER_DAY;
      const pace = measuredPace(from, await closed(from), to, await closed(to));
      this.paceRead = { pace, at: Date.now() };
      return pace;
    } catch {
      return LEDGER_SECONDS;
    }
  }

  /** What decides when a new pass may first buy, read now. */
  private buyHistory(camp: string, pass: PassView | null): Promise<BuyHistory> {
    return readBuyHistory(this.chain, camp, DEPLOYMENT.contracts.swapGuard, pass);
  }

  /** The latest ledger and the {@link BuyHistory} at the moment of signing. */
  async signingHistory(camp: string): Promise<{ ledger: number; history: BuyHistory }> {
    const ledger = (await this.chain.rpc.getLatestLedger()).sequence;
    const pass = await readPass(this.chain, camp, DEPLOYMENT.contracts.swapGuard, ledger);
    return { ledger, history: await this.buyHistory(camp, pass) };
  }

  /**
   * Whether the camp's contract instance is on chain. Only an answer without the
   * entry means "not deployed": a failed read throws, so a passing RPC error never
   * shows a deployed camp as missing (which disabled `Hold to sign` and offered the
   * deploy again). Once seen, a camp stays seen: contracts are never removed.
   */
  /** Whether the camp is on chain now, read again (a deploy may have landed since the last poll). */
  async isDeployed(camp: string): Promise<boolean> {
    this.campSeen = false;
    return this.exists(camp);
  }

  private async exists(contract: string): Promise<boolean> {
    if (this.campSeen) return true;
    const { entries } = await this.chain.rpc.getLedgerEntries(
      new Contract(contract).getFootprint(),
    );
    this.campSeen = entries.length > 0;
    return this.campSeen;
  }

  private async entryBalances(): Promise<CampView["entry"]> {
    const none = { exists: false, read: true, xlm: 0n, usdc: null, ustry: null };
    // Horizon answers 404 for an account that does not exist yet, which the browser logs
    // as a console error on every read; until the entry account has been seen, the RPC,
    // which answers an empty list instead, says whether it exists.
    if (!this.entrySeen) {
      const key = xdr.LedgerKey.account(
        new xdr.LedgerKeyAccount({
          accountId: Keypair.fromPublicKey(this.owner.entry).xdrAccountId(),
        }),
      );
      if ((await this.chain.rpc.getLedgerEntries(key)).entries.length === 0) return none;
      this.entrySeen = true;
    }
    const acc = await this.wallet.account();
    if (acc === null) return none;
    const usdc =
      acc.trustlines.find((t) => t.code === "USDC" && t.issuer === DEPLOYMENT.assets.usdcIssuer)
        ?.balance ?? null;
    // Mainnet USTRY is the account's trustline (0 without one); testnet pUSTRY is a contract token.
    const ustry = await this.wallet.entryBondBalance(acc);
    return { exists: true, read: true, xlm: acc.xlm, usdc, ustry };
  }

  /** Testnet: friendbot plays the exchange. */
  async friendbot(): Promise<void> {
    if (!PRACTICE) throw new Error("no friendbot here");
    await this.chain.friendbot(this.owner.entry);
  }

  /** Onboarding: the USDC trustline (and USTRY on mainnet) in one classic transaction. */
  async addTrustlines(): Promise<string | null> {
    return this.wallet.addTrustlines();
  }

  /**
   * Deploys the camp with both proofs of possession (LMS leaf 0), signed once
   * per camp in this session: a footprint miss (another camp created between
   * simulation and inclusion moves the factory's shared counter) is retried
   * by `sendDeploy` with the same signed bytes, and a later attempt in this
   * session, after any failure, sends those bytes again instead of signing
   * leaf 0 a second time.
   *
   * A reload between attempts loses the cached proofs and the next attempt
   * signs the same message with leaf 0 again (an LMS signature is randomized,
   * so the bytes differ). Two signatures under one leaf can weaken that leaf,
   * but this is harmless on chain: the only place the chain accepts leaf 0 is
   * a camp constructor, and this camp's constructor sets the leaf mark past
   * it, so a leaf that landed is never accepted again and a weakened leaf 0
   * cannot authorize anything on this camp.
   */
  async deploy(camp: string): Promise<SorobanResult> {
    if (this.proofs?.camp !== camp) {
      const message = popMessage(
        this.chain.network.passphrase,
        camp,
        this.owner.mldsaKeyHash,
        this.owner.lmsPublicKey,
      );
      this.proofs = { camp, pop: await this.worker.pop(message) };
    }
    const result = await sendDeploy(
      (args) => this.wallet.invoke(campConfig.factory, "deploy", args),
      camp,
      this.owner,
      this.proofs.pop,
    );
    await setCampAddress(NETWORK, camp, this.owner.entry);
    return result;
  }

  /**
   * The keeper's pass call for the network's published agent key (decision
   * 13). The sign sheet decodes this object and the same object is signed.
   */
  passCall(
    camp: string,
    plan: Plan,
    maxPrice: bigint,
    validUntil: number,
    renew: boolean,
  ): ContractCall {
    return renew
      ? calls.updateKeeper(camp, plan, maxPrice, validUntil)
      : calls.grantKeeper(camp, fromHex(DEPLOYMENT.agent.keyHash), plan, maxPrice, validUntil);
  }

  /** The camp's pass as the chain holds it now; null when it has none. */
  async passNow(camp: string): Promise<PassView | null> {
    const ledger = (await this.chain.rpc.getLatestLedger()).sequence;
    return readPass(this.chain, camp, DEPLOYMENT.contracts.swapGuard, ledger);
  }

  revokeCall(camp: string): ContractCall {
    return calls.revokeKeeper(camp);
  }

  /** Signs an owner call (both post-quantum keys) and sends it, paid by the entry wallet. */
  async ownerCall(camp: string, call: ContractCall): Promise<SorobanResult> {
    return (await this.wallet.ownerCall(camp, call)).result;
  }

  /** The keeper's stats on the swap guard: buys, USDC spent and the last buy's ledger. */
  async guardStats(camp: string): Promise<{ buys: number; usdcIn: bigint; lastBuyLedger: number }> {
    const s = (await this.chain.read(DEPLOYMENT.contracts.swapGuard, "stats", [addr(camp)])) as {
      buys: number;
      usdc_in: bigint;
      last_buy_ledger: number;
    };
    return { buys: s.buys, usdcIn: s.usdc_in, lastBuyLedger: s.last_buy_ledger };
  }

  /**
   * The ceiling to sign with, read when the owner holds to sign. On testnet
   * the practice pool is first moved back to its target, waiting at most 30 s,
   * and the ceiling is taken from that target, never from the pool's price:
   * another visitor's sale or a practice dip can leave the pool a few percent
   * low, and a limit taken from it would stop every buy after the dip. When
   * the pool is not at its target afterwards, or the service does not answer,
   * this throws and nothing is signed.
   */
  async signingCeiling(): Promise<PassCeiling> {
    if (!PRACTICE) return this.defaultCeiling();
    const reply = await this.practice<unknown>("rebalance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(30_000),
    }).catch((cause: unknown) => {
      throw new PoolPriceUnknown({ cause });
    });
    return { ...passCeiling(readPoolTarget(reply), null), warn: null };
  }

  /**
   * The pass's default price ceiling: 3% over the lower of the pool's spot
   * price and a fresh NAV, with a warning when the two are far apart or
   * there is no NAV ({@link passCeiling}). On the practice site it is taken
   * from the pool's target, which is the same NAV, as when signing
   * ({@link signingCeiling}); from the pool's price only without one.
   */
  async defaultCeiling(): Promise<PassCeiling> {
    const r = (await this.chain.read(campConfig.pool, "get_reserves")) as bigint[];
    const spot = ((r[campConfig.usdcIdx] ?? 0n) * UNIT) / (r[campConfig.ustryIdx] ?? 1n);
    const nav = await this.readNav().then(
      (n) => freshNav(n, Math.floor(Date.now() / 1000)),
      () => null,
    );
    if (PRACTICE) return { ...passCeiling(nav ?? spot, null), warn: null };
    return passCeiling(spot, nav);
  }

  /**
   * Convert and sweep under the camp cap (decision 27); `confirmed` is the
   * $X of the user's explicit `Move $X into camp`, which ends the exit hold.
   * `onMove` runs before each transaction that moves money: often there is none.
   */
  async convertAndSweep(
    camp: string,
    confirmed: bigint | null = null,
    onMove?: () => void,
  ): Promise<SweepResult> {
    return this.wallet.convertAndSweep(camp, confirmed, onMove);
  }

  /** The `Take out` sheet's plan, with the sale minimum it shows (decision 28). */
  async quoteTakeOut(camp: string, asUsdc: boolean): Promise<TakeOutPlan> {
    return this.wallet.quoteTakeOut(camp, asUsdc);
  }

  /**
   * Take out exactly the plan the sheet showed: camp -> entry wallet, then
   * the bound sale; `onStep` hears of each landed transaction as it lands.
   */
  async takeOut(
    camp: string,
    plan: TakeOutPlan,
    onStep?: (step: TakeOutStep) => void,
  ): Promise<TakeOutResult> {
    return this.wallet.takeOut(camp, plan, onStep);
  }

  /** `Hold to sell at $X` for every bond in the entry wallet, from its live balance. */
  async entryBondOffer(): Promise<EntryBondOffer | null> {
    return this.wallet.entryBondOffer();
  }

  /** `Move back into camp`: every bond in the entry wallet to this camp. */
  async moveBondsToCamp(camp: string): Promise<{ hash: string; bonds: bigint }> {
    return this.wallet.moveBondsToCamp(camp);
  }

  /** What a send to an exchange would move now and what stays in the entry wallet. */
  async previewExchangeSend(asXlm: boolean): Promise<ExchangeSendPreview> {
    return this.wallet.previewExchangeSend(asXlm);
  }

  /** The signed owner request that may still land, or null. */
  async pendingOwnerCall(camp: string): Promise<PendingOwnerCall | null> {
    return this.wallet.pendingOwnerCall(camp);
  }

  /** Sends the pending signed owner request again, as it was signed; null when none is pending. */
  async finishPendingOwnerCall(camp: string): Promise<SorobanResult | null> {
    return (await this.wallet.finishPendingOwnerCall(camp))?.result ?? null;
  }

  /** `Hold to sell at $X`: the explicit tap, for the offer's bonds with $X as the minimum. */
  async sellNow(offer: SaleOffer): Promise<SaleResult> {
    return this.wallet.sellNow(offer);
  }

  /** On unlock, before any sweep: an interrupted take-out sale runs at its signed minimum. */
  async resumePendingSale(camp: string): Promise<SaleResult | null> {
    return this.wallet.resumePendingSale(camp);
  }

  /**
   * Checks an exchange address, memo and SEP-29 before anything moves, and
   * that the address exists on Stellar and, for `As USDC`, can receive
   * USDC; throws the one-line error. A take-out calls it before the camp is
   * emptied, so a wrong address never strands the money halfway.
   */
  async checkExchangeSend(
    destination: string,
    memo: string,
    noMemo: boolean,
    asXlm = true,
  ): Promise<void> {
    await this.wallet.checkExchangeSend(destination, memo, noMemo);
    const d = destination.trim();
    const account = StrKey.isValidMed25519PublicKey(d)
      ? MuxedAccount.fromAddress(d, "0").baseAccount().accountId()
      : d;
    // A send to the entry wallet itself would only convert the USDC and pay it back to itself.
    if (account === this.owner.entry) throw new ExchangeCheckError("ownEntry");
    const found = await this.chain.horizon.loadAccount(account).then(
      (a) => a,
      (e: unknown) => {
        if ((e as { response?: { status?: number } }).response?.status === 404) return null;
        throw e;
      },
    );
    if (found === null) throw new ExchangeCheckError("noAccount");
    if (!asXlm) {
      const line = found.balances.find(
        (b) =>
          "asset_code" in b &&
          b.asset_code === "USDC" &&
          "asset_issuer" in b &&
          b.asset_issuer === DEPLOYMENT.assets.usdcIssuer,
      );
      const authorized = line !== undefined && (!("is_authorized" in line) || line.is_authorized);
      if (!authorized) throw new ExchangeCheckError("noUsdc");
    }
  }

  /**
   * Everything the entry wallet may send (all USDC, XLM above its reserve
   * and fee float) to an exchange, as XLM (default) or USDC, with a memo.
   * Offered in every state, also before the camp exists.
   */
  async sendToExchange(
    destination: string,
    memo: string,
    noMemo: boolean,
    asXlm: boolean,
  ): Promise<{ hash: string; sent: ExchangeSendAmounts; paid: ExchangeSendAmounts }> {
    return this.wallet.sendToExchange({ destination, memo, noMemo, asXlm });
  }

  /** Whether a send whose answer was lost has landed; null while Stellar does not say. */
  async landedAfterAll(hash: string): Promise<boolean | null> {
    return this.wallet.landedAfterAll(hash);
  }

  /** Practice routes of the testnet service (absent from the mainnet build). */
  async practice<T>(path: string, init?: RequestInit): Promise<T> {
    if (!PRACTICE) throw new Error("no such route on this site");
    const res = await fetch(`/api/practice/${path}`, init).catch(() => {
      throw new PracticeFailure(path, "unreachable");
    });
    if (!res.ok) {
      const body: unknown = await res.json().catch(() => null);
      throw new PracticeRefusal(path, res.status, refusalCode(body));
    }
    return (await res.json().catch(() => {
      throw new PracticeFailure(path, "unreadable");
    })) as T;
  }
}

/** The exchange address cannot take this send; nothing was signed or sent. */
export class ExchangeCheckError extends Error {
  constructor(readonly reason: "noAccount" | "noUsdc" | "ownEntry") {
    super(
      reason === "noAccount"
        ? "This exchange address does not exist on Stellar. Nothing was signed or sent."
        : reason === "ownEntry"
          ? "This is your own entry wallet. Nothing was signed or sent."
          : "This exchange address has no USDC trustline: choose As XLM, or another address. Nothing was signed or sent.",
    );
  }
}

export { mlDsaKeyHash };
