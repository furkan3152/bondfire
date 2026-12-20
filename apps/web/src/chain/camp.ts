/**
 * Everything the owner app reads from and sends to Stellar. Owner actions
 * are paid by the entry wallet (decision 14); camp actions are signed under
 * rule 0 with both post-quantum keys from the key worker.
 */
import { Contract, Keypair, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import {
  Chain,
  EntryWallet,
  NETWORKS,
  addr,
  bytes,
  calls,
  freshNav,
  fromHex,
  mlDsaKeyHash,
  popMessage,
  readMainnetNav,
  sendDeploy,
  u32,
  type CampConfig,
  type ContractCall,
  type DeployProofs,
  type SaleOffer,
  type SaleResult,
  type SorobanResult,
  type SweepResult,
  type TakeOutPlan,
  type TakeOutResult,
  type TxSigner,
} from "@bondfire/core";

import { DEPLOYMENT, IS_TESTNET, NETWORK } from "../env.ts";
import { UNIT, type CampView, type KeeperPass } from "./constants.ts";
import { entryStore, setCampAddress } from "../store/secure.ts";
import { PracticeFailure, PracticeRefusal, refusalCode } from "../ui/practice.ts";
import type { KeyWorker } from "../worker/client.ts";
import type { OwnerPublicInfo } from "../worker/protocol.ts";

/** The smallest keeper buy the app counts as possible: 1 USDC. */
const MIN_BUY = UNIT;

/**
 * The first ledger at which the spending window has room for `min` again:
 * entries leave the window `period` ledgers after they were spent. Null if
 * no entry in the window frees enough.
 */
export function reopenLedger(
  data: {
    spending_limit: bigint;
    period_ledgers: number;
    spending_history: { amount: bigint; ledger_sequence: number }[];
  },
  ledger: number,
  min: bigint,
): number | null {
  const live = data.spending_history
    .filter((e) => e.ledger_sequence > ledger - data.period_ledgers)
    .sort((a, b) => a.ledger_sequence - b.ledger_sequence);
  let spent = live.reduce((n, e) => n + e.amount, 0n);
  for (const e of live) {
    spent -= e.amount;
    if (data.spending_limit - spent >= min) return e.ledger_sequence + data.period_ledgers;
  }
  return null;
}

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
  /** The proofs of possession signed for a camp in this session ({@link deploy}). */
  private proofs: { camp: string; pop: DeployProofs } | null = null;

  constructor(
    readonly worker: KeyWorker,
    readonly owner: OwnerPublicInfo,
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
        ustry:
          IS_TESTNET || ustryIssuer === undefined ? null : { code: "USTRY", issuer: ustryIssuer },
      },
      this.entry,
      owner,
      (digest, leaf) => worker.signDigest(digest, leaf),
      entryStore(NETWORK),
    );
  }

  /** The camp address the factory gives these keys (known before deploy). */
  async campAddress(): Promise<string> {
    return (await this.chain.read(campConfig.factory, "predict_address", [
      bytes(this.owner.mldsaKeyHash),
      bytes(this.owner.lmsPublicKey),
      bytes(this.owner.salt),
    ])) as string;
  }

  async read(camp: string): Promise<CampView> {
    const ledger = (await this.chain.rpc.getLatestLedger()).sequence;
    const entry = await this.entryBalances();
    const campExists = await this.exists(camp);
    let fuel = 0n;
    let bonds = 0n;
    let keeper: KeeperPass | null = null;
    let remaining: bigint | null = null;
    let reopensAt: number | null = null;
    let nextLeaf = 0;
    let buys = 0;
    if (campExists) {
      fuel = (await this.chain.read(campConfig.usdc, "balance", [addr(camp)])) as bigint;
      bonds = (await this.chain.read(campConfig.ustry, "balance", [addr(camp)])) as bigint;
      nextLeaf = Number(await this.chain.read(camp, "lms_next_leaf"));
      const k = (await this.chain.read(camp, "keeper")) as {
        weekly_limit: bigint;
        max_price: bigint;
        valid_until: number;
        pay_rule: number;
        agent_key_hash: Uint8Array;
      } | null;
      if (k) {
        keeper = {
          weeklyLimit: k.weekly_limit,
          maxPrice: k.max_price,
          validUntil: k.valid_until,
          agentKeyHash: [...k.agent_key_hash].map((b) => b.toString(16).padStart(2, "0")).join(""),
        };
        const data = (await this.chain.read(
          DEPLOYMENT.contracts.spendingLimit,
          "get_spending_limit_data",
          [u32(k.pay_rule), addr(camp)],
        )) as {
          spending_limit: bigint;
          period_ledgers: number;
          spending_history: { amount: bigint; ledger_sequence: number }[];
        };
        const spent = data.spending_history
          .filter((e) => e.ledger_sequence > ledger - data.period_ledgers)
          .reduce((n, e) => n + e.amount, 0n);
        remaining = data.spending_limit > spent ? data.spending_limit - spent : 0n;
        if (remaining < MIN_BUY) {
          const at = reopenLedger(data, ledger, MIN_BUY);
          if (at !== null) reopensAt = await this.ledgerTime(at, ledger);
        }
      }
      const stats = (await this.chain.read(DEPLOYMENT.contracts.swapGuard, "stats", [
        addr(camp),
      ])) as { buys: number };
      buys = stats.buys;
    }
    // The exit hold: a held sack is never swept (decision 27).
    const held = campExists ? await this.wallet.held(camp) : false;
    // Shown as "NAV unavailable" when the read fails or is stale, never as 0 (decision 20).
    const nav: CampView["nav"] = await readMainnetNav().then(
      (n) => (freshNav(n, Math.floor(Date.now() / 1000)) === null ? null : n),
      () => null,
    );
    const reserves = (await this.chain.read(campConfig.pool, "get_reserves")) as bigint[];
    const ru = reserves[campConfig.usdcIdx] ?? 0n;
    const rb = reserves[campConfig.ustryIdx] ?? 0n;
    return {
      ledger,
      entry,
      camp,
      campExists,
      fuel,
      bonds,
      keeper,
      remaining,
      reopensAt,
      nextLeaf,
      buys,
      nav,
      poolPrice: rb > 0n ? (ru * UNIT) / rb : null,
      held,
      readAt: Date.now(),
    };
  }

  /**
   * When `target` closes, in Unix ms: the latest ledger's close time plus
   * the gap at the pace of the last 1,000 ledgers; null if Horizon fails.
   */
  private async ledgerTime(target: number, latest: number): Promise<number | null> {
    try {
      // The SDK types a single-ledger call as a page; Horizon returns one ledger record.
      const closed = async (seq: number) => {
        const r = (await this.chain.horizon.ledgers().ledger(seq).call()) as unknown as {
          closed_at: string;
        };
        return Date.parse(r.closed_at);
      };
      const now = await closed(latest);
      const pace = (now - (await closed(latest - 1000))) / 1000;
      return now + (target - latest) * pace;
    } catch {
      return null;
    }
  }

  /**
   * Whether the camp's contract instance is on chain. Only an answer without the
   * entry means "not deployed": a failed read throws, so a passing RPC error never
   * shows a deployed camp as missing (which disabled `Hold to sign` and offered the
   * deploy again). Once seen, a camp stays seen: contracts are never removed.
   */
  private async exists(contract: string): Promise<boolean> {
    if (this.campSeen) return true;
    const { entries } = await this.chain.rpc.getLedgerEntries(
      new Contract(contract).getFootprint(),
    );
    this.campSeen = entries.length > 0;
    return this.campSeen;
  }

  private async entryBalances(): Promise<CampView["entry"]> {
    const none = { exists: false, xlm: 0n, usdc: null, ustry: null };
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
    // pUSTRY is a contract token: its balance is read from the contract.
    const ustry = (await this.chain.read(campConfig.ustry, "balance", [
      addr(this.owner.entry),
    ])) as bigint;
    return { exists: true, xlm: acc.xlm, usdc, ustry };
  }

  /** Testnet: friendbot plays the exchange. */
  async friendbot(): Promise<void> {
    if (!IS_TESTNET) throw new Error("no friendbot on mainnet");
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
      (args) => this.chain.invokeWith(this.entry, campConfig.factory, "deploy", args),
      camp,
      this.owner,
      this.proofs.pop,
    );
    await setCampAddress(NETWORK, camp);
    return result;
  }

  /**
   * The keeper's pass call for the network's published agent key (decision
   * 13). The sign sheet decodes this object and the same object is signed.
   */
  passCall(
    camp: string,
    weeklyLimit: bigint,
    maxPrice: bigint,
    validUntil: number,
    renew: boolean,
  ): ContractCall {
    return renew
      ? calls.updateKeeper(camp, weeklyLimit, maxPrice, validUntil)
      : calls.grantKeeper(
          camp,
          fromHex(DEPLOYMENT.agent.keyHash),
          weeklyLimit,
          maxPrice,
          validUntil,
        );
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

  /** The pass's default price ceiling: spot plus 3%, under the vault's spot x 1.05 bound. */
  async defaultCeiling(): Promise<bigint> {
    const r = (await this.chain.read(campConfig.pool, "get_reserves")) as bigint[];
    const spot = ((r[campConfig.usdcIdx] ?? 0n) * UNIT) / (r[campConfig.ustryIdx] ?? 1n);
    return (spot * 103n) / 100n;
  }

  /**
   * Convert and sweep under the camp cap (decision 27); `confirmed` is the
   * $X of the user's explicit `Move $X into camp`, which ends the exit hold.
   */
  async convertAndSweep(camp: string, confirmed: bigint | null = null): Promise<SweepResult> {
    return this.wallet.convertAndSweep(camp, confirmed);
  }

  /** The `Take out` sheet's plan, with the sale minimum it shows (decision 28). */
  async quoteTakeOut(camp: string, asUsdc: boolean): Promise<TakeOutPlan> {
    return this.wallet.quoteTakeOut(camp, asUsdc);
  }

  /** Take out exactly the plan the sheet showed: camp -> entry wallet, then the bound sale. */
  async takeOut(camp: string, plan: TakeOutPlan): Promise<TakeOutResult> {
    return this.wallet.takeOut(camp, plan);
  }

  /** `Sell now at $X?`: the explicit tap, for the offer's bonds with $X as the minimum. */
  async sellNow(offer: SaleOffer): Promise<SaleResult> {
    return this.wallet.sellNow(offer);
  }

  /** On unlock, before any sweep: an interrupted take-out sale runs at its signed minimum. */
  async resumePendingSale(camp: string): Promise<SaleResult | null> {
    return this.wallet.resumePendingSale(camp);
  }

  /** Checks an exchange address, memo and SEP-29 before anything moves; throws the one-line error. */
  async checkExchangeSend(destination: string, memo: string, noMemo: boolean): Promise<void> {
    await this.wallet.checkExchangeSend(destination, memo, noMemo);
  }

  /**
   * Everything the entry wallet may send (all USDC, XLM above its reserve
   * and fee float) to an exchange, as XLM (default) or USDC, with a memo.
   * Offered in every state, also before the camp exists.
   */
  async sendToExchange(destination: string, memo: string, noMemo: boolean, asXlm: boolean) {
    return this.wallet.sendToExchange({ destination, memo, noMemo, asXlm });
  }

  /** Practice routes of the testnet service (absent from the mainnet build). */
  async practice<T>(path: string, init?: RequestInit): Promise<T> {
    if (!IS_TESTNET) throw new Error("practice routes are testnet only");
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

export { mlDsaKeyHash };
