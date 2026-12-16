/**
 * Everything the owner app reads from and sends to Stellar. Owner actions
 * are paid by the entry wallet (decision 14); camp actions are signed under
 * rule 0 with both post-quantum keys from the key worker.
 */
import { TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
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
  signatureLeaf,
  u32,
  type CampConfig,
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
import type { KeyWorker } from "../worker/client.ts";
import type { OwnerPublicInfo } from "../worker/protocol.ts";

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
    let nextLeaf = 0;
    let buys = 0;
    let usdcIn = 0n;
    let lastBuyLedger = 0;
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
      }
      const stats = (await this.chain.read(DEPLOYMENT.contracts.swapGuard, "stats", [
        addr(camp),
      ])) as { buys: number; usdc_in: bigint; last_buy_ledger: number };
      buys = stats.buys;
      usdcIn = stats.usdc_in;
      lastBuyLedger = stats.last_buy_ledger;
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
      nextLeaf,
      buys,
      usdcIn,
      lastBuyLedger,
      nav,
      poolPrice: rb > 0n ? (ru * UNIT) / rb : null,
      held,
      readAt: Date.now(),
    };
  }

  private async exists(contract: string): Promise<boolean> {
    try {
      await this.chain.rpc.getContractWasmByContractId(contract);
      return true;
    } catch {
      return false;
    }
  }

  private async entryBalances(): Promise<CampView["entry"]> {
    const acc = await this.wallet.account();
    if (acc === null) return { exists: false, xlm: 0n, usdc: null, ustry: null };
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

  /** Deploys the camp with both proofs of possession (LMS leaf 0). */
  async deploy(camp: string): Promise<SorobanResult> {
    const message = popMessage(
      this.chain.network.passphrase,
      camp,
      this.owner.mldsaKeyHash,
      this.owner.lmsPublicKey,
    );
    const pop = await this.worker.pop(message);
    if (signatureLeaf(pop.lms) !== 0) throw new Error("proof of possession must use leaf 0");
    const result = await this.chain.invokeWith(this.entry, campConfig.factory, "deploy", [
      bytes(this.owner.mldsaKeyHash),
      bytes(this.owner.lmsPublicKey),
      bytes(pop.mldsa),
      bytes(pop.lms),
      bytes(this.owner.salt),
    ]);
    await setCampAddress(NETWORK, camp);
    return result;
  }

  /** The keeper's pass for the network's published agent key (decision 13). */
  async grant(
    camp: string,
    weeklyLimit: bigint,
    maxPrice: bigint,
    validUntil: number,
    renew: boolean,
  ): Promise<SorobanResult> {
    const call = renew
      ? calls.updateKeeper(camp, weeklyLimit, maxPrice, validUntil)
      : calls.grantKeeper(
          camp,
          fromHex(DEPLOYMENT.agent.keyHash),
          weeklyLimit,
          maxPrice,
          validUntil,
        );
    return (await this.wallet.ownerCall(camp, call)).result;
  }

  async revoke(camp: string): Promise<SorobanResult> {
    return (await this.wallet.ownerCall(camp, calls.revokeKeeper(camp))).result;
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
    const res = await fetch(`/api/practice/${path}`, init);
    if (!res.ok) throw new Error(`practice ${path}: ${String(res.status)}`);
    return (await res.json()) as T;
  }
}

export { mlDsaKeyHash };
