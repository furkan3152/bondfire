/**
 * Everything the owner app reads from and sends to Stellar. Owner actions
 * are paid by the entry wallet (decision 14); camp actions are signed under
 * rule 0 with both post-quantum keys from the key worker.
 */
import {
  Asset,
  BASE_FEE,
  Memo,
  NotFoundError,
  Operation,
  TransactionBuilder,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  Chain,
  NETWORKS,
  addr,
  bytes,
  calls,
  fromHex,
  i128,
  mlDsaKeyHash,
  popMessage,
  readMainnetNav,
  remoteOwnerSigner,
  signatureLeaf,
  submitCampCallWith,
  u128,
  u32,
  type CampConfig,
  type SorobanResult,
  type TxSigner,
} from "@bondfire/core";

import { DEPLOYMENT, IS_TESTNET, NETWORK } from "../env.ts";
import { reserveLeaf, setCampAddress } from "../store/secure.ts";
import type { KeyWorker } from "../worker/client.ts";
import type { OwnerPublicInfo } from "../worker/protocol.ts";

export const UNIT = 10_000_000n;
/** XLM the entry wallet keeps for its own fees (SPEC conventions). */
export const FEE_FLOAT = 3n * UNIT;
/**
 * The funding minimum `N` shown on `Add wood` (decision 27): the account
 * reserve (1), the USDC and USTRY trustlines (0.5 each), the fee float (3)
 * and the camp deploy and keeper-pass rent and fees, rounded up.
 */
export const FUNDING_MIN = 9n * UNIT;
/** Judge path, step 3: at most 25 USDC is converted on testnet. */
export const TESTNET_CONVERT_MAX = 25n * UNIT;
/** Seconds between keeper runs (every 15 minutes). */
export const KEEPER_PERIOD = 15 * 60;

export interface KeeperPass {
  weeklyLimit: bigint;
  maxPrice: bigint;
  validUntil: number;
  agentKeyHash: string;
}

export interface CampView {
  ledger: number;
  entry: { exists: boolean; xlm: bigint; usdc: bigint | null; ustry: bigint | null };
  camp: string;
  campExists: boolean;
  fuel: bigint;
  bonds: bigint;
  keeper: KeeperPass | null;
  remaining: bigint | null;
  nextLeaf: number;
  buys: number;
  nav: { nav7: bigint; timestamp: number } | null;
  /** Spot price of the pool, USDC per USTRY with 7 decimals. */
  poolPrice: bigint | null;
  readAt: number;
}

const usdcAsset = new Asset("USDC", DEPLOYMENT.assets.usdcIssuer);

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

const toUnits = (decimal: string) => {
  const [w = "0", f = ""] = decimal.split(".");
  return BigInt(w) * UNIT + BigInt(f.padEnd(7, "0").slice(0, 7));
};
const toDecimal = (units: bigint) => {
  const s = units.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7)}`;
};

export class CampChain {
  readonly chain = new Chain(NETWORKS[NETWORK]);
  readonly entry: TxSigner;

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
      ])) as { buys: number };
      buys = stats.buys;
    }
    // Shown as "NAV unavailable" when the read fails, never as 0.
    const nav: CampView["nav"] = await readMainnetNav().catch(() => null);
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
      nav,
      poolPrice: rb > 0n ? (ru * UNIT) / rb : null,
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
    try {
      const acc = await this.chain.horizon.loadAccount(this.owner.entry);
      let xlm = 0n;
      let usdc: bigint | null = null;
      let ustry: bigint | null = null;
      for (const b of acc.balances) {
        if (b.asset_type === "native") xlm = toUnits(b.balance);
        else if (
          "asset_code" in b &&
          b.asset_code === "USDC" &&
          b.asset_issuer === DEPLOYMENT.assets.usdcIssuer
        ) {
          usdc = toUnits(b.balance);
        }
      }
      // pUSTRY is a contract token: its balance is read from the contract.
      ustry = (await this.chain.read(campConfig.ustry, "balance", [
        addr(this.owner.entry),
      ])) as bigint;
      return { exists: true, xlm, usdc, ustry };
    } catch (error) {
      if (
        error instanceof NotFoundError ||
        (error as { response?: { status?: number } }).response?.status === 404
      ) {
        return { exists: false, xlm: 0n, usdc: null, ustry: null };
      }
      throw error;
    }
  }

  /** Testnet: friendbot plays the exchange. */
  async friendbot(): Promise<void> {
    if (!IS_TESTNET) throw new Error("no friendbot on mainnet");
    await this.chain.friendbot(this.owner.entry);
  }

  private async classic(ops: ReturnType<typeof Operation.payment>[], memo?: Memo): Promise<string> {
    const account = await this.chain.horizon.loadAccount(this.owner.entry);
    const b = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.chain.network.passphrase,
    }).setTimeout(120);
    for (const op of ops) b.addOperation(op);
    if (memo) b.addMemo(memo);
    const signed = await this.entry.signTransaction(b.build());
    // Horizon's submit runs the SEP-29 memo-required check for us.
    try {
      return (await this.chain.horizon.submitTransaction(signed)).hash;
    } catch (error) {
      const codes = (error as { response?: { data?: { extras?: { result_codes?: unknown } } } })
        .response?.data?.extras?.result_codes;
      if (codes) {
        throw new Error(`Stellar refused the transaction: ${JSON.stringify(codes)}.`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  async addTrustline(): Promise<string> {
    return this.classic([Operation.changeTrust({ asset: usdcAsset })]);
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

  private async ownerSign(camp: string) {
    const onChain = Number(await this.chain.read(camp, "lms_next_leaf"));
    const leaf = await reserveLeaf(NETWORK, onChain);
    return remoteOwnerSigner(
      this.chain,
      campConfig,
      { mldsaPublicKey: this.owner.mldsaPublicKey, lmsPublicKey: this.owner.lmsPublicKey },
      leaf,
      (digest, l) => this.worker.signDigest(digest, l),
    );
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
    return submitCampCallWith(this.chain, this.entry, call, camp, await this.ownerSign(camp));
  }

  async revoke(camp: string): Promise<SorobanResult> {
    return submitCampCallWith(
      this.chain,
      this.entry,
      calls.revokeKeeper(camp),
      camp,
      await this.ownerSign(camp),
    );
  }

  /** The pass's default price ceiling: spot plus 3%, under the vault's spot x 1.05 bound. */
  async defaultCeiling(): Promise<bigint> {
    const r = (await this.chain.read(campConfig.pool, "get_reserves")) as bigint[];
    const spot = ((r[campConfig.usdcIdx] ?? 0n) * UNIT) / (r[campConfig.ustryIdx] ?? 1n);
    return (spot * 103n) / 100n;
  }

  /**
   * XLM -> USDC in the entry wallet with a bounded minimum, then the USDC
   * into the camp. Keeps FEE_FLOAT XLM; on testnet converts at most 25 USDC.
   */
  async convertAndSweep(
    camp: string,
    capUsdc: bigint,
  ): Promise<{ convert: string | null; sweep: string | null }> {
    const view = await this.entryBalances();
    let convert: string | null = null;
    const spendable = view.xlm - FEE_FLOAT - 2n * UNIT; // reserves for the account and trustline
    // Testnet: a fixed 25 USDC (judge path, step 3); mainnet: up to the camp cap.
    const want = IS_TESTNET ? TESTNET_CONVERT_MAX : capUsdc;
    if (spendable > UNIT && want > 0n) {
      const paths = await this.chain.horizon
        .strictReceivePaths([Asset.native()], usdcAsset, toDecimal(want))
        .call();
      const best = paths.records[0];
      if (best) {
        const cost = toUnits(best.source_amount);
        const sendMax = (cost * 101n) / 100n;
        if (sendMax <= spendable) {
          convert = await this.classic([
            Operation.pathPaymentStrictReceive({
              sendAsset: Asset.native(),
              sendMax: toDecimal(sendMax),
              destination: this.owner.entry,
              destAsset: usdcAsset,
              destAmount: toDecimal(want),
            }),
          ]);
        }
      }
    }
    const usdc = (await this.chain.read(campConfig.usdc, "balance", [
      addr(this.owner.entry),
    ])) as bigint;
    const sweep =
      usdc > 0n
        ? (
            await this.chain.invokeWith(this.entry, campConfig.usdc, "transfer", [
              addr(this.owner.entry),
              addr(camp),
              i128(usdc),
            ])
          ).hash
        : null;
    return { convert, sweep };
  }

  /** Take out: camp -> entry wallet under rule 0; then the sale in the entry wallet. */
  async takeOut(
    camp: string,
  ): Promise<{ out: string; sale: string; usdc: bigint; atLeast: bigint; bonds: bigint }> {
    // The live balance, not the last poll: a load-balanced RPC can lag a ledger.
    const bonds = (await this.chain.read(campConfig.ustry, "balance", [addr(camp)])) as bigint;
    if (bonds === 0n) throw new Error("The camp holds no bonds. Nothing was sent.");
    const out = await submitCampCallWith(
      this.chain,
      this.entry,
      calls.transfer(campConfig.ustry, camp, this.owner.entry, bonds),
      camp,
      await this.ownerSign(camp),
    );
    const quote = (await this.chain.read(campConfig.pool, "estimate_swap", [
      u32(campConfig.ustryIdx),
      u32(campConfig.usdcIdx),
      u128(bonds),
    ])) as bigint;
    const atLeast = (quote * 99n) / 100n;
    const before = (await this.chain.read(campConfig.usdc, "balance", [
      addr(this.owner.entry),
    ])) as bigint;
    const sale = await this.chain.invokeWith(this.entry, campConfig.pool, "swap", [
      addr(this.owner.entry),
      u32(campConfig.ustryIdx),
      u32(campConfig.usdcIdx),
      u128(bonds),
      u128(atLeast),
    ]);
    const after = (await this.chain.read(campConfig.usdc, "balance", [
      addr(this.owner.entry),
    ])) as bigint;
    return { out: out.hash, sale: sale.hash, usdc: after - before, atLeast, bonds };
  }

  /** USDC from the entry wallet to an exchange, as XLM (default) or USDC, with a memo. */
  async sendToExchange(
    destination: string,
    memo: string | null,
    usdc: bigint,
    asXlm: boolean,
  ): Promise<string> {
    const m =
      memo === null
        ? undefined
        : /^\d{1,19}$/.test(memo)
          ? Memo.id(memo)
          : Memo.text(memo.slice(0, 28));
    if (!asXlm) {
      return this.classic(
        [Operation.payment({ destination, asset: usdcAsset, amount: toDecimal(usdc) })],
        m,
      );
    }
    // A fresh quote for each attempt; the minimum is 2% under it. Two attempts.
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const paths = await this.chain.horizon
        .strictSendPaths(usdcAsset, toDecimal(usdc), [Asset.native()])
        .call();
      const best = paths.records[0];
      if (!best) throw new Error("No route from USDC to XLM right now.");
      try {
        return await this.classic(
          [
            Operation.pathPaymentStrictSend({
              sendAsset: usdcAsset,
              sendAmount: toDecimal(usdc),
              destination,
              destAsset: Asset.native(),
              destMin: toDecimal((toUnits(best.destination_amount) * 98n) / 100n),
              path: best.path.map((p) =>
                p.asset_type === "native"
                  ? Asset.native()
                  : new Asset(p.asset_code, p.asset_issuer),
              ),
            }),
          ],
          m,
        );
      } catch (error) {
        last = error;
      }
    }
    throw last;
  }

  /** Practice routes of the testnet service (absent from the mainnet build). */
  async practice<T>(path: string, init?: RequestInit): Promise<T> {
    if (!IS_TESTNET) throw new Error("practice routes are testnet only");
    const res = await fetch(`/api/practice/${path}`, init);
    if (!res.ok) throw new Error(`practice ${path}: ${String(res.status)}`);
    return (await res.json()) as T;
  }
}

export { mlDsaKeyHash, toDecimal, toUnits };
