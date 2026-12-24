/**
 * The order of the entry wallet's chain I/O (`EntryWallet`), against an
 * in-memory ledger that stands in for Soroban RPC and Horizon. Only the
 * calls these flows make are modelled; anything else throws.
 */
import {
  Account,
  Address,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { signVaultEntry } from "../../src/auth.ts";
import {
  calls,
  campAddress,
  submitCampCall,
  submitCampCallWith,
  type CampConfig,
  type ContractCall,
} from "../../src/camp.ts";
import { Chain, isFootprintMiss, type SorobanResult, type TxSigner } from "../../src/chain.ts";
import {
  CAMP_CAP,
  FEE_ANSWER_MS,
  FEE_FLOAT,
  FeeHighError,
  MemoryEntryStore,
  SWEEP_FEE,
  conversionAllowance,
  percentOf,
  toUnits,
  NAV_MAX_AGE,
  UNIT,
  AlreadyLandedError,
  FeeShortError,
  MaybeLandedError,
  TransactionFailedError,
  TransactionTimeError,
  type ExitHold,
  type HorizonOperationLike,
  type NavReading,
} from "../../src/entry/index.ts";
import {
  EntryWallet,
  isPoolPriceRefusal,
  takeOutCalls,
  type DigestSigner,
  type EntryOwner,
} from "../../src/entry/wallet.ts";
import { mlDsaKeyHash } from "../../src/keys.ts";
import { MAINNET_REDSTONE_FEED } from "../../src/nav.ts";

const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const CFG: CampConfig = {
  factory: contract(),
  mldsaVerifier: contract(),
  lmsVerifier: contract(),
  pool: contract(),
  usdc: contract(),
  ustry: contract(),
  usdcIdx: 0,
  ustryIdx: 1,
};
const USDC = { code: "USDC", issuer: Keypair.random().publicKey() };
const USTRY = { code: "USTRY", issuer: Keypair.random().publicKey() };
const ENTRY = Keypair.random().publicKey();
const EXCHANGE = Keypair.random().publicKey();
const NAV = 10_834_580n;
const owner: EntryOwner = {
  entry: ENTRY,
  mldsaPublicKey: new Uint8Array(32),
  lmsPublicKey: new Uint8Array(56),
  salt: new Uint8Array(32),
};
/** The owner's camp, as the wallet computes it. */
const CAMP = campAddress("Test SDF Network ; September 2015", CFG.factory, {
  ...owner,
  mldsaKeyHash: mlDsaKeyHash(owner.mldsaPublicKey),
});
const now = () => Math.floor(Date.now() / 1000);

interface Call {
  contract: string;
  method: string;
  args: unknown[];
}

/** A ledger of token balances with the RPC and Horizon calls the entry wallet makes. */
class FakeChain {
  readonly balances = new Map<string, bigint>();
  readonly invoked: Call[] = [];
  readonly submitted: unknown[] = [];
  xlm = 50n * UNIT;
  mark = 5;
  ledger = 100;
  /** Pool quote for selling `bonds` USTRY. */
  poolQuote: (bonds: bigint) => bigint | null = (b) => b;
  /** Settles before an invoke proceeds (to hold a flow mid-way, or fail it). */
  gate: () => Promise<void> = () => Promise.resolve();
  /** Classic strict-send quote USTRY -> USDC; null for no route. */
  classicQuote: bigint | null = null;
  /** Horizon answers no path request while set. */
  pathsDown = false;
  submit: (tx: unknown) => Promise<{ hash: string }> = () => Promise.resolve({ hash: "classic" });
  pathCalls = 0;
  /** `token/holder` balances their issuer froze. */
  readonly frozen = new Set<string>();
  /** Whether the entry account has a USTRY trustline (read on mainnet only). */
  ustryTrustline = true;
  /** What `predict_address` answers. */
  predicted = CAMP;
  /** What Horizon still shows while it is behind: reads left, and the balances of then. */
  behind: { reads: number; balances: Map<string, bigint> } | null = null;
  /** The ledger of the last change of the entry account. */
  changed = 0;

  /** The ledger the RPC server names, when it lies about it. */
  namedLedger: number | null = null;
  /** Fails Horizon's account reads while set. */
  accountError: Error | null = null;
  /** The entry account's operations on Horizon, newest first. */
  operations: HorizonOperationLike[] = [];

  network = { passphrase: "Test SDF Network ; September 2015" };

  balance(token: string, holder: string): bigint {
    return this.balances.get(`${token}/${holder}`) ?? 0n;
  }
  set(token: string, holder: string, amount: bigint): void {
    this.balances.set(`${token}/${holder}`, amount);
  }

  read(c: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const a = args.map((x) => scValToNative(x) as unknown);
    if (method === "balance") return Promise.resolve(this.balance(c, a[0] as string));
    if (method === "authorized") {
      return Promise.resolve(!this.frozen.has(`${c}/${a[0] as string}`));
    }
    if (method === "lms_next_leaf") return Promise.resolve(this.mark);
    if (method === "predict_address") return Promise.resolve(this.predicted);
    if (method === "is_vault") return Promise.resolve(a[0] === CAMP);
    if (method === "estimate_swap") {
      const q = this.poolQuote(a[2] as bigint);
      return q === null ? Promise.reject(new Error("no quote")) : Promise.resolve(q);
    }
    return Promise.reject(new Error(`unexpected read ${method}`));
  }

  /** The prepared fee of a call the entry account pays, stroops. */
  invokeFee = 1_000n;

  async invokeWith(
    signer: TxSigner,
    c: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<SorobanResult> {
    const a = args.map((x) => scValToNative(x) as unknown);
    await signer.signTransaction({ fee: this.invokeFee.toString() } as unknown as Transaction);
    this.invoked.push({ contract: c, method, args: a });
    await this.gate();
    if (method === "transfer") {
      const [from, to, amount] = a as [string, string, bigint];
      this.set(c, from, this.balance(c, from) - amount);
      this.set(c, to, this.balance(c, to) + amount);
    } else if (method === "swap") {
      const [who, , , bonds, outMin] = a as [string, number, number, bigint, bigint];
      const out = this.poolQuote(bonds) ?? 0n;
      if (out < outMin) throw new Error("Error(Contract, #slippage)");
      this.set(CFG.ustry, who, this.balance(CFG.ustry, who) - bonds);
      this.set(CFG.usdc, who, this.balance(CFG.usdc, who) + out);
    } else {
      throw new Error(`unexpected invoke ${method}`);
    }
    this.changed = this.ledger;
    return {
      hash: `${method}-${String(this.invoked.length)}`,
      ledger: this.ledger,
      returnValue: null,
    };
  }

  // Owner calls (Soroban). The fee payer's sequence number, the auth nonces
  // the host has seen used, and the version of the pool state a camp call
  // reads: a simulation's footprint names the version it read, and a
  // transaction whose footprint names another version fails the way the
  // host fails it (testnet tx a78b1b67...febfb), spending its fee and
  // sequence number and nothing else.
  seq = 10n;
  poolVersion = 0;
  private nextNonce = 1n;
  readonly usedNonces = new Set<string>();
  /** The next entry's nonce is already used when it reaches the ledger. */
  nonceTaken = false;
  /** Replaces what a recording simulation returns as authorization. */
  recordAs: (entry: xdr.SorobanAuthorizationEntry) => xdr.SorobanAuthorizationEntry[] = (e) => [e];
  /** Resource fee of a recording and of an enforcing simulation. */
  fees = { recording: 1_000n, enforce: 1_000n };
  simulations = 0;
  /** Every owner transaction sent, landed or failed. */
  readonly ownerSent: { hash: string; auth: string[]; call: ContractCall; landed: boolean }[] = [];
  /** Runs as each owner transaction reaches the ledger, before it is applied. */
  beforeApply: () => void = () => undefined;

  private footprintKey(version: number): xdr.LedgerKey {
    return xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, version) }),
    );
  }

  private invocation(tx: Transaction) {
    const op = tx.operations[0] as Operation.InvokeHostFunction;
    if (op.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
    return { op, fn: op.func.invokeContract };
  }

  private simulate(tx: Transaction) {
    this.simulations++;
    const { op, fn } = this.invocation(tx);
    const base = { _parsed: true as const, id: "1", latestLedger: this.ledger, events: [] };
    if (op.auth !== undefined && op.auth.length > 0) {
      // Enforce mode: the signed entry must be signed, unexpired and unused.
      for (const entry of op.auth) {
        const refusal = this.authRefusal(entry);
        if (refusal !== null) return { ...base, error: refusal };
      }
    }
    const enforce = op.auth !== undefined && op.auth.length > 0;
    const fee = (enforce ? this.fees.enforce : this.fees.recording).toString();
    const recorded = enforce
      ? op.auth
      : this.recordAs(
          new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
              new xdr.SorobanAddressCredentials({
                address: Address.fromString(CAMP).toScAddress(),
                nonce: xdr.Int64.fromString((this.nextNonce++).toString()),
                signatureExpirationLedger: 0,
                signature: xdr.ScVal.scvVoid(),
              }),
            ),
            rootInvocation: new xdr.SorobanAuthorizedInvocation({
              function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(fn),
              subInvocations: [],
            }),
          }),
        );
    return {
      ...base,
      minResourceFee: fee,
      transactionData: new SorobanDataBuilder()
        .setReadOnly([this.footprintKey(this.poolVersion)])
        .setResourceFee(BigInt(fee)),
      result: { auth: recorded, retval: xdr.ScVal.scvVoid() },
    };
  }

  private authRefusal(entry: xdr.SorobanAuthorizationEntry): string | null {
    const wire = entry.toXdrObject() as {
      credentials: {
        address?: { nonce: bigint; signatureExpirationLedger: number; signature: { type: number } };
      };
    };
    const c = wire.credentials.address;
    if (c === undefined) return "not an address entry";
    if (c.signature.type === 1) return "unsigned entry"; // scvVoid
    if (c.signatureExpirationLedger < this.ledger) return "signature expired";
    if (this.usedNonces.has(String(c.nonce))) return "nonce already used";
    return null;
  }

  /** `Chain.send` for owner calls: applies the transaction or fails it as the host would. */
  send(tx: Transaction): Promise<SorobanResult> {
    const { op, fn } = this.invocation(tx);
    const hash = Buffer.from(tx.hash()).toString("hex");
    const call: ContractCall = {
      contract: Address.fromScAddress(fn.contractAddress).toString(),
      method: String(fn.functionName),
      args: fn.args,
    };
    const auth = (op.auth ?? []).map((e) => e.toXdr("base64"));
    this.seq++;
    this.beforeApply();
    const env = tx.toEnvelope() as unknown as {
      v1: {
        tx: { ext: { sorobanData: { resources: { footprint: { readOnly: xdr.LedgerKey[] } } } } };
      };
    };
    const footprint = env.v1.tx.ext.sorobanData.resources.footprint.readOnly.map((k) =>
      k.toXdr("base64"),
    );
    const sent = { hash, auth, call, landed: false };
    this.ownerSent.push(sent);
    if (!footprint.includes(this.footprintKey(this.poolVersion).toXdr("base64"))) {
      return Promise.reject(
        new TransactionFailedError(hash, isFootprintMiss([footprintMissEvent()])),
      );
    }
    for (const entry of op.auth ?? []) {
      if (this.nonceTaken || this.authRefusal(entry) !== null)
        return Promise.reject(new TransactionFailedError(hash));
    }
    for (const entry of op.auth ?? []) {
      const wire = entry.toXdrObject() as { credentials: { address: { nonce: bigint } } };
      this.usedNonces.add(String(wire.credentials.address.nonce));
    }
    if (call.method === "transfer") {
      const [from, to, amount] = call.args.map((x) => scValToNative(x) as unknown) as [
        string,
        string,
        bigint,
      ];
      this.set(call.contract, from, this.balance(call.contract, from) - amount);
      this.set(call.contract, to, this.balance(call.contract, to) + amount);
    }
    this.mark++; // the camp's LMS mark moves past the leaf that signed
    sent.landed = true;
    this.changed = this.ledger;
    return Promise.resolve({ hash, ledger: this.ledger, returnValue: null });
  }

  /** The `Chain` pipeline helpers the wallet calls (fee, time bounds, settled simulation). */
  builder(account: Account): Promise<TransactionBuilder> {
    return Promise.resolve(
      new TransactionBuilder(account, {
        fee: "100",
        networkPassphrase: this.network.passphrase,
      }).setTimeout(120),
    );
  }
  inclusionFee = () => Promise.resolve("100");
  networkNow = () => Promise.resolve(now());
  timeRefusal = (kind: "late" | "early", hash: string | null = null) =>
    new TransactionTimeError(kind, hash);
  nextLedger = () => {
    this.ledger++;
    return Promise.resolve();
  };
  signingLedger = () => Chain.prototype.signingLedger.call(this as unknown as Chain);
  simulateSettled = (tx: Transaction) => Promise.resolve(this.simulate(tx));

  readonly rpc = {
    getLatestLedger: () => Promise.resolve({ sequence: this.namedLedger ?? this.ledger }),
    getAccount: (id: string) => Promise.resolve(new Account(id, this.seq.toString())),
    simulateTransaction: (tx: Transaction) => Promise.resolve(this.simulate(tx)),
  };

  /** The account record; `balances` are those Horizon knows of. */
  private account(id: string) {
    const stale = this.behind;
    if (stale !== null && --stale.reads < 0) this.behind = null;
    const known = this.behind === null ? this.balances : this.behind.balances;
    const held = (token: string) => known.get(`${token}/${id}`) ?? 0n;
    const units = (u: bigint) => {
      const s = u.toString().padStart(8, "0");
      return `${s.slice(0, -7)}.${s.slice(-7)}`;
    };
    return Object.assign(new Account(id, "1"), {
      subentry_count: 2,
      last_modified_ledger: this.behind === null ? this.changed : 0,
      balances: [
        { asset_type: "native", balance: units(this.xlm) },
        {
          asset_type: "credit_alphanum4",
          asset_code: USDC.code,
          asset_issuer: USDC.issuer,
          balance: units(held(CFG.usdc)),
          is_authorized: true,
        },
        // Mainnet USTRY is a classic asset: its balance is the trustline's.
        ...(this.ustryTrustline
          ? [
              {
                asset_type: "credit_alphanum12",
                asset_code: USTRY.code,
                asset_issuer: USTRY.issuer,
                balance: units(held(CFG.ustry)),
                is_authorized: !this.frozen.has(`${CFG.ustry}/${id}`),
              },
            ]
          : []),
      ],
      data_attr: {},
    });
  }

  /** Classic transactions Horizon finds by hash, and whether they succeeded. */
  readonly onLedger = new Map<string, boolean>();

  readonly horizon = {
    loadAccount: (id: string) =>
      this.accountError === null
        ? Promise.resolve(this.account(id))
        : Promise.reject(this.accountError),
    ledgers: () => {
      const q = {
        order: () => q,
        limit: () => q,
        call: () =>
          Promise.resolve({
            records: [{ sequence: this.ledger, closed_at: new Date().toISOString() }],
          }),
      };
      return q;
    },
    operations: () => {
      const q = {
        forAccount: () => q,
        order: () => q,
        limit: () => q,
        call: () => Promise.resolve({ records: this.operations }),
      };
      return q;
    },
    strictSendPaths: () => ({
      call: () => {
        this.pathCalls++;
        if (this.pathsDown) return Promise.reject(new Error("504"));
        return Promise.resolve({
          records:
            this.classicQuote === null
              ? []
              : [{ destination_amount: decimal(this.classicQuote), path: [] }],
        });
      },
    }),
    strictReceivePaths: () => ({
      call: () => {
        this.pathCalls++;
        return Promise.resolve({ records: [{ source_amount: "10.0000000", path: [] }] });
      },
    }),
    transactions: () => ({
      transaction: (hash: string) => ({
        call: () =>
          this.onLedger.has(hash)
            ? Promise.resolve({ successful: this.onLedger.get(hash) })
            : Promise.reject(new Error("404")),
      }),
    }),
    submitTransaction: (tx: unknown) => {
      this.submitted.push(tx);
      return this.submit(tx);
    },
  };
}

const decimal = (u: bigint) => {
  const s = u.toString().padStart(8, "0");
  return `${s.slice(0, -7)}.${s.slice(-7)}`;
};

const signer: TxSigner = {
  publicKey: () => ENTRY,
  signTransaction: (tx) => Promise.resolve(tx),
};

/** The footprint-miss `error` event of testnet tx a78b1b67...febfb (RPC bytes). */
const footprintMissEvent = () =>
  xdr.DiagnosticEvent.fromXdr(
    "AAAAAAAAAAAAAAABonfWrhzMd+GuQmJN8MzSN7nOSxa+JZbUzWti8+PI1EcAAAACAAAAAAAAAAIAAAAPAAAABWVycm9yAAAAAAAAAgAAAAMAAAAFAAAAEAAAAAEAAAACAAAADgAAADt0cnlpbmcgdG8gYWNjZXNzIGNvbnRyYWN0IGluc3RhbmNlIG91dHNpZGUgb2YgdGhlIGZvb3RwcmludAAAAAASAAAAAVBFzV7Acpp2j9WtAlBYUt9PAo3Ogw5axSIJukhIOy8B",
    "base64",
  );

/** A key-worker double: records each request; the LMS bytes carry the leaf as real ones do. */
function recordingKeyWorker() {
  const requests: { digest: string; leaf: number }[] = [];
  const sign: DigestSigner = (digest, leaf) => {
    requests.push({ digest: Buffer.from(digest).toString("hex"), leaf });
    const lms = new Uint8Array(64);
    new DataView(lms.buffer).setUint32(0, leaf);
    return Promise.resolve({ mldsa: new Uint8Array(32), lms });
  };
  return { requests, sign };
}

function wallet(
  chain: FakeChain,
  opts: {
    network?: "testnet" | "mainnet";
    nav?: () => Promise<NavReading>;
    xlm?: () => Promise<NavReading>;
    signDigest?: DigestSigner;
    confirmFee?: (fee: bigint) => Promise<boolean>;
    /** The wallet reads the mainnet feed itself. */
    ownNav?: boolean;
  } = {},
) {
  const store = new MemoryEntryStore();
  const network = opts.network ?? "testnet";
  const w = new EntryWallet(
    chain as unknown as Chain,
    {
      network,
      camp: CFG,
      usdc: USDC,
      ustry: network === "mainnet" ? USTRY : null,
      ...(opts.ownNav === true
        ? {}
        : { readNav: opts.nav ?? (() => Promise.resolve({ nav7: NAV, timestamp: now() - 60 })) }),
      ...(opts.confirmFee === undefined ? {} : { confirmFee: opts.confirmFee }),
      ...(opts.xlm === undefined ? {} : { readXlm: opts.xlm }),
    },
    signer,
    owner,
    opts.signDigest ?? (() => Promise.reject(new Error("no owner signature in these tests"))),
    store,
  );
  return { w, store };
}

const swaps = (c: FakeChain) => c.invoked.filter((x) => x.method === "swap");
const sweeps = (c: FakeChain) => c.invoked.filter((x) => x.method === "transfer");

describe("Sell now at $X? (defect: sold the whole USTRY balance)", () => {
  it("sells exactly the bonds the offer was priced for", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 101n * UNIT); // 100 kept earlier "As USTRY", 1 just taken out
    const { w } = wallet(chain);
    const r = await w.sellNow({ bonds: UNIT, atLeast: (UNIT * 995n) / 1000n });
    expect(r.sold).toBe(true);
    expect(swaps(chain)).toHaveLength(1);
    expect(swaps(chain)[0]?.args[3]).toBe(UNIT);
    expect(chain.balance(CFG.ustry, ENTRY)).toBe(100n * UNIT);
  });

  it("keeps the offer's bonds in a price miss and refuses when fewer are held", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 3n * UNIT);
    chain.poolQuote = (b) => b / 2n;
    const { w } = wallet(chain);
    const r = await w.sell(2n * UNIT, 2n * UNIT);
    expect(r).toEqual({
      sold: false,
      offer: { bonds: 2n * UNIT, atLeast: (UNIT * 995n) / 1000n },
      reason: "price",
    });
    await expect(w.sellNow({ bonds: 4n * UNIT, atLeast: UNIT })).rejects.toThrow(
      "The entry wallet holds less USTRY than this sale. Nothing was sold.",
    );
    expect(swaps(chain)).toHaveLength(0);
  });
});

describe("Move $X into camp (defect: re-converted held XLM and moved more than $X)", () => {
  const takenOut = async (store: MemoryEntryStore) => {
    await store.saveHold({ since: 1, reason: "exit" });
  };

  it("moves at most $X, converts nothing and ends the hold after the sweep", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 8n * UNIT);
    const { w, store } = wallet(chain);
    await takenOut(store);
    const r = await w.convertAndSweep(CAMP, 5n * UNIT);
    expect(r.convert).toBeNull();
    expect(chain.pathCalls).toBe(0);
    expect(chain.submitted).toHaveLength(0);
    expect(sweeps(chain)).toHaveLength(1);
    expect(sweeps(chain)[0]?.args[2]).toBe(5n * UNIT);
    expect(await store.loadHold()).toBeNull();
  });

  it("keeps the hold when the sweep does not land", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 8n * UNIT);
    chain.gate = () => Promise.reject(new Error("timeout"));
    const { w, store } = wallet(chain);
    await takenOut(store);
    await expect(w.convertAndSweep(CAMP, 8n * UNIT)).rejects.toThrow("timeout");
    expect(await store.loadHold()).not.toBeNull();
  });

  it("the automatic sweep stays off while the hold is set", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 8n * UNIT);
    const { w, store } = wallet(chain);
    await takenOut(store);
    expect((await w.convertAndSweep(CAMP)).skipped).toBe("held");
    expect(sweeps(chain)).toHaveLength(0);
  });
});

describe("one money operation at a time (defect: a sweep raced a take-out)", () => {
  it("a sweep queued during a sale waits for it and then sees the hold it set", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 2n * UNIT);
    chain.set(CFG.usdc, ENTRY, 0n);
    let release: () => void = () => undefined;
    const released = new Promise<void>((r) => {
      release = r;
    });
    chain.gate = () => released;
    const { w } = wallet(chain);
    const sale = w.sell(2n * UNIT, UNIT);
    // The sale is waiting inside its swap; its proceeds are not in the wallet yet.
    await new Promise((r) => setTimeout(r, 10));
    const sweep = w.convertAndSweep(CAMP);
    await new Promise((r) => setTimeout(r, 10));
    expect(sweeps(chain)).toHaveLength(0);
    release();
    expect((await sale).sold).toBe(true);
    const s = await sweep;
    expect(s.skipped).toBe("held");
    expect(sweeps(chain)).toHaveLength(0);
    expect(chain.balance(CFG.usdc, ENTRY)).toBe(2n * UNIT);
  });
});

describe("NAV freshness in the entry wallet (defect: stale NAV valued the camp)", () => {
  const camp = (chain: FakeChain) => {
    chain.set(CFG.ustry, CAMP, 10n * UNIT);
    chain.poolQuote = () => 9n * UNIT;
  };

  it("a stale reading is unavailable and never becomes the last good NAV", async () => {
    const chain = new FakeChain();
    camp(chain);
    const stale = { nav7: 2n * UNIT, timestamp: now() - NAV_MAX_AGE - 1 };
    const { w, store } = wallet(chain, { nav: () => Promise.resolve(stale) });
    expect(await w.campValue(CAMP)).toBe(9n * UNIT);
    expect(await store.loadLastNav()).toBeNull();
  });

  it("a future-dated reading is unavailable too", async () => {
    const chain = new FakeChain();
    camp(chain);
    const ahead = { nav7: UNIT / 2n, timestamp: now() + 3600 };
    const { w, store } = wallet(chain, { nav: () => Promise.resolve(ahead) });
    expect(await w.campValue(CAMP)).toBe(9n * UNIT);
    expect(await store.loadLastNav()).toBeNull();
  });

  it("a fresh reading values the camp and is kept", async () => {
    const chain = new FakeChain();
    camp(chain);
    const { w, store } = wallet(chain);
    expect(await w.campValue(CAMP)).toBe((10n * UNIT * NAV) / UNIT);
    expect(await store.loadLastNav()).toBe(NAV);
  });

  it("the take-out sale has no minimum on mainnet with a stale NAV", async () => {
    const chain = new FakeChain();
    camp(chain);
    const stale = { nav7: NAV, timestamp: now() - NAV_MAX_AGE - 60 };
    const { w } = wallet(chain, { network: "mainnet", nav: () => Promise.resolve(stale) });
    const plan = await w.quoteTakeOut(CAMP, true);
    expect(plan.atLeast).toBeNull();
    expect(plan.noMinimum).toBe("navUnavailable");
  });
});

describe("resumed sale (defect: sold earlier USTRY or dropped a valid sale)", () => {
  const pendingHold = (baseline: bigint): ExitHold => ({
    since: 1,
    reason: "takeout",
    pendingSale: { bonds: UNIT, atLeast: (UNIT * 995n) / 1000n, baseline },
  });
  const transferEntry = () => {
    const c = calls.transfer(CFG.ustry, CAMP, ENTRY, UNIT);
    return {
      leaf: 7,
      expiration: 200,
      auth: [],
      call: { contract: c.contract, method: c.method, args: c.args.map((a) => a.toXdr("base64")) },
    };
  };

  it("waits while its transfer is a pending entry, even when earlier USTRY covers it", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 100n * UNIT); // kept earlier; the transfer has not landed
    const { w, store } = wallet(chain);
    await store.saveHold(pendingHold(100n * UNIT));
    await store.savePending({ entry: transferEntry(), expiredUnlanded: 0 });
    expect(await w.resumePendingSale(CAMP)).toBeNull();
    expect(swaps(chain)).toHaveLength(0);
    expect((await store.loadHold())?.pendingSale?.bonds).toBe(UNIT);
  });

  it("sells exactly its bonds once the transfer has landed", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 101n * UNIT);
    const { w, store } = wallet(chain);
    await store.saveHold(pendingHold(100n * UNIT));
    const r = await w.resumePendingSale(CAMP);
    expect(r?.sold).toBe(true);
    expect(swaps(chain)[0]?.args[3]).toBe(UNIT);
    expect((await store.loadHold())?.pendingSale).toBeUndefined();
  });

  it("is dropped when the transfer cannot land any more", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 100n * UNIT);
    chain.ledger = 500; // past the entry's expiration
    const { w, store } = wallet(chain);
    await store.saveHold(pendingHold(100n * UNIT));
    await store.savePending({ entry: transferEntry(), expiredUnlanded: 0 });
    expect(await w.resumePendingSale(CAMP)).toBeNull();
    expect(swaps(chain)).toHaveLength(0);
    const hold = await store.loadHold();
    expect(hold?.pendingSale).toBeUndefined();
    expect(hold?.reason).toBe("sale");
  });
});

describe("classic sale failure (defect: any error fell through to the pool)", () => {
  const setup = () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 10n * UNIT);
    chain.classicQuote = 2n * UNIT;
    return chain;
  };

  it("a timeout may have landed: it is thrown and the pool does not sell again", async () => {
    const chain = setup();
    chain.submit = () =>
      Promise.reject(Object.assign(new Error("504"), { response: { status: 504 } }));
    const { w } = wallet(chain, { network: "mainnet" });
    await expect(w.sell(UNIT, UNIT)).rejects.toBeInstanceOf(MaybeLandedError);
    expect(chain.submitted).toHaveLength(1);
    expect(swaps(chain)).toHaveLength(0);
  });

  it("a price refusal moved nothing: the pool is tried", async () => {
    const chain = setup();
    chain.submit = () =>
      Promise.reject(
        Object.assign(new Error("400"), {
          response: {
            status: 400,
            data: {
              extras: {
                result_codes: { transaction: "tx_failed", operations: ["op_under_dest_min"] },
              },
            },
          },
        }),
      );
    const { w } = wallet(chain, { network: "mainnet" });
    const r = await w.sell(UNIT, UNIT);
    expect(r.sold).toBe(true);
    expect(swaps(chain)).toHaveLength(1);
  });
});

describe("Send to exchange and the hold (defect: cleared the hold with USDC left)", () => {
  const send = (w: EntryWallet, xlm?: boolean) =>
    w.sendToExchange({
      destination: EXCHANGE,
      memo: "123",
      noMemo: false,
      asXlm: false,
      ...(xlm === undefined ? {} : { xlm }),
    });

  it("keeps the hold while take-out USDC is still in the entry wallet", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 4n * UNIT);
    // The send lands but the USDC is still there (e.g. it arrived after the read).
    const { w, store } = wallet(chain);
    await store.saveHold({ since: 1, reason: "takeout" });
    await send(w);
    expect(await store.loadHold()).not.toBeNull();
  });

  it("ends the hold once everything it held has left", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 4n * UNIT);
    chain.submit = () => {
      chain.set(CFG.usdc, ENTRY, 0n);
      return Promise.resolve({ hash: "sent" });
    };
    const { w, store } = wallet(chain);
    await store.saveHold({ since: 1, reason: "takeout" });
    expect((await send(w)).sent.usdc).toBe(4n * UNIT);
    expect(await store.loadHold()).toBeNull();
  });

  it("keeps the hold when the XLM was held back", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 4n * UNIT);
    chain.submit = () => {
      chain.set(CFG.usdc, ENTRY, 0n);
      return Promise.resolve({ hash: "sent" });
    };
    const { w, store } = wallet(chain);
    await store.saveHold({ since: 1, reason: "exit" });
    await send(w, false);
    expect(await store.loadHold()).not.toBeNull();
  });
});

describe("owner call after a stale footprint (testnet tx a78b1b67...febfb)", () => {
  const sentAuth = (c: FakeChain) => c.ownerSent.map((t) => t.auth);

  it("resubmits the same signed entry once; one leaf signs one digest", async () => {
    const chain = new FakeChain();
    const worker = recordingKeyWorker();
    const { w, store } = wallet(chain, { signDigest: worker.sign });
    // The pool's state changes between the enforce simulation and the ledger, once.
    let changes = 1;
    chain.beforeApply = () => {
      if (changes-- > 0) chain.poolVersion++;
    };
    const out = await w.ownerCall(CAMP, calls.revokeKeeper(CAMP));
    expect(out.resubmitted).toBe(false);
    expect(worker.requests).toEqual([{ digest: expect.any(String) as string, leaf: out.leaf }]);
    expect(chain.ownerSent.map((t) => t.landed)).toEqual([false, true]);
    const [first, second] = sentAuth(chain);
    expect(second).toEqual(first);
    expect(chain.ownerSent[0]?.hash).not.toBe(chain.ownerSent[1]?.hash);
    // Recording, enforce, and the enforce simulation of the retry.
    expect(chain.simulations).toBe(3);
    expect(chain.mark).toBe(6);
    expect(chain.usedNonces.size).toBe(1);
    expect((await store.loadPending()).entry).toBeNull();
  });

  it("stops after the third miss and keeps the signed entry pending, unchanged", async () => {
    const chain = new FakeChain();
    const worker = recordingKeyWorker();
    const { w, store } = wallet(chain, { signDigest: worker.sign });
    chain.beforeApply = () => {
      chain.poolVersion++;
    };
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toBeInstanceOf(
      TransactionFailedError,
    );
    expect(worker.requests).toHaveLength(1);
    expect(chain.ownerSent).toHaveLength(3);
    expect(chain.mark).toBe(5);
    const pending = (await store.loadPending()).entry;
    expect(pending?.auth).toEqual(sentAuth(chain)[0]);

    // The next owner call of the same request resubmits that entry before any new leaf.
    chain.beforeApply = () => undefined;
    const again = await w.ownerCall(CAMP, calls.revokeKeeper(CAMP));
    expect(again.resubmitted).toBe(true);
    expect(worker.requests).toHaveLength(1);
    expect(sentAuth(chain)[3]).toEqual(sentAuth(chain)[0]);
  });

  it("finishPendingOwnerCall sends the waiting entry as signed, without a new signature", async () => {
    const chain = new FakeChain();
    const worker = recordingKeyWorker();
    const { w, store } = wallet(chain, { signDigest: worker.sign });
    expect(await w.finishPendingOwnerCall(CAMP)).toBeNull();
    chain.beforeApply = () => {
      chain.poolVersion++;
    };
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toBeInstanceOf(
      TransactionFailedError,
    );
    chain.beforeApply = () => undefined;
    const done = await w.finishPendingOwnerCall(CAMP);
    expect(done?.resubmitted).toBe(true);
    expect(worker.requests).toHaveLength(1);
    expect(sentAuth(chain)[3]).toEqual(sentAuth(chain)[0]);
    expect((await store.loadPending()).entry).toBeNull();
    expect(await w.finishPendingOwnerCall(CAMP)).toBeNull();
  });

  it("a failure that is not a footprint miss is not retried", async () => {
    const chain = new FakeChain();
    const worker = recordingKeyWorker();
    const { w } = wallet(chain, { signDigest: worker.sign });
    // The nonce is used before the transaction reaches the ledger: an auth failure.
    chain.nonceTaken = true;
    const failure = await w.ownerCall(CAMP, calls.revokeKeeper(CAMP)).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransactionFailedError);
    expect((failure as TransactionFailedError).footprintMiss).toBe(false);
    expect(chain.ownerSent).toHaveLength(1);
    expect(worker.requests).toHaveLength(1);
  });
});

describe("owner signature from the key worker (defect class: a leaf signs two messages)", () => {
  it("refuses an LMS signature at another leaf than the camp's mark; nothing is sent", async () => {
    const chain = new FakeChain();
    const worker = recordingKeyWorker();
    // The worker answers with the leaf after the one it was asked for.
    const wrongLeaf: DigestSigner = (digest, leaf) => worker.sign(digest, leaf + 1);
    const { w } = wallet(chain, { signDigest: wrongLeaf });
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toThrow(
      "LMS signature uses another leaf",
    );
    expect(chain.ownerSent).toHaveLength(0);
    expect(chain.mark).toBe(5);
  });
});

describe("script owner calls (submitCampCall) after a stale footprint", () => {
  /** An owner entry signer that counts its signatures (test double for `ownerSigner`). */
  const countingSigner = () => {
    const signer = {
      signs: 0,
      sign: (entry: xdr.SorobanAuthorizationEntry, latest: number) => {
        signer.signs++;
        return signVaultEntry(entry, {
          networkPassphrase: chain0.network.passphrase,
          expirationLedger: latest + 36,
          ruleIds: [0],
          sign: (digest) => [
            { verifier: CFG.mldsaVerifier, keyData: new Uint8Array(32), sigData: digest },
          ],
        });
      },
    };
    return signer;
  };
  const feePayer = Keypair.random();
  const chain0 = new FakeChain();

  it("signs once and sends the same signed entry again after one miss", async () => {
    const chain = new FakeChain();
    const owner = countingSigner();
    let changes = 1;
    chain.beforeApply = () => {
      if (changes-- > 0) chain.poolVersion++;
    };
    const call = calls.revokeKeeper(CAMP);
    const out = await submitCampCall(chain as unknown as Chain, feePayer, call, CAMP, owner.sign);
    expect(owner.signs).toBe(1);
    expect(chain.ownerSent.map((t) => t.landed)).toEqual([false, true]);
    expect(chain.ownerSent[1]?.auth).toEqual(chain.ownerSent[0]?.auth);
    expect(out.hash).toBe(chain.ownerSent[1]?.hash);
    // Recording, enforce, and the enforce simulation of the retry.
    expect(chain.simulations).toBe(3);
    expect(chain.usedNonces.size).toBe(1);
  });

  it("stops after the third miss without signing again", async () => {
    const chain = new FakeChain();
    const owner = countingSigner();
    chain.beforeApply = () => {
      chain.poolVersion++;
    };
    const failure = await submitCampCallWith(
      chain as unknown as Chain,
      signer,
      calls.revokeKeeper(CAMP),
      CAMP,
      owner.sign,
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransactionFailedError);
    expect((failure as TransactionFailedError).footprintMiss).toBe(true);
    expect(chain.ownerSent).toHaveLength(3);
    expect(owner.signs).toBe(1);
  });

  it("does not retry a failure that is not a footprint miss", async () => {
    const chain = new FakeChain();
    const owner = countingSigner();
    chain.nonceTaken = true;
    const failure = await submitCampCallWith(
      chain as unknown as Chain,
      signer,
      calls.revokeKeeper(CAMP),
      CAMP,
      owner.sign,
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransactionFailedError);
    expect((failure as TransactionFailedError).footprintMiss).toBe(false);
    expect(chain.ownerSent).toHaveLength(1);
    expect(owner.signs).toBe(1);
  });
});

describe("takeOutCalls: what a take-out signs", () => {
  it("is the USTRY then the USDC transfer camp -> entry, and only what the plan moves", () => {
    const plan = { bonds: 3n * UNIT, fuel: 2n * UNIT };
    expect(takeOutCalls(CFG, CAMP, ENTRY, plan)).toEqual({
      bonds: calls.transfer(CFG.ustry, CAMP, ENTRY, 3n * UNIT),
      fuel: calls.transfer(CFG.usdc, CAMP, ENTRY, 2n * UNIT),
    });
    const t = takeOutCalls(CFG, CAMP, ENTRY, plan).bonds;
    expect(t?.contract).toBe(CFG.ustry);
    expect(t?.method).toBe("transfer");
    expect(t?.args.map((a) => scValToNative(a) as unknown)).toEqual([CAMP, ENTRY, 3n * UNIT]);
    expect(takeOutCalls(CFG, CAMP, ENTRY, { bonds: 0n, fuel: UNIT }).bonds).toBeNull();
    expect(takeOutCalls(CFG, CAMP, ENTRY, { bonds: UNIT, fuel: 0n }).fuel).toBeNull();
  });

  it("the entry wallet's take-out submits exactly these calls, one signature each", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, CAMP, 3n * UNIT);
    chain.set(CFG.usdc, CAMP, 2n * UNIT);
    const worker = recordingKeyWorker();
    const { w } = wallet(chain, { signDigest: worker.sign });
    const plan = await w.quoteTakeOut(CAMP, false);
    const steps: string[] = [];
    const result = await w.takeOut(CAMP, plan, (s) => steps.push(s.step));
    // Each landed transfer is reported as it lands, in order.
    expect(steps).toEqual(["bonds", "fuel"]);
    expect(result.bondsOut).not.toBeNull();
    const expected = takeOutCalls(CFG, CAMP, ENTRY, plan);
    const xdrOf = (c: ContractCall | null | undefined) =>
      c === null || c === undefined
        ? null
        : { contract: c.contract, method: c.method, args: c.args.map((a) => a.toXdr("base64")) };
    expect(chain.ownerSent.map((t) => xdrOf(t.call))).toEqual([
      xdrOf(expected.bonds),
      xdrOf(expected.fuel),
    ]);
    // Each signed entry authorizes that call and nothing else.
    for (const [i, t] of chain.ownerSent.entries()) {
      const entry = xdr.SorobanAuthorizationEntry.fromXdr(t.auth[0] ?? "", "base64");
      const fn = entry.rootInvocation.function;
      if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("not a call");
      expect(String(fn.contractFn.functionName)).toBe("transfer");
      expect(fn.contractFn.args.map((a) => a.toXdr("base64"))).toEqual(
        [expected.bonds, expected.fuel][i]?.args.map((a) => a.toXdr("base64")),
      );
      expect(entry.rootInvocation.subInvocations).toHaveLength(0);
    }
    expect(worker.requests.map((r) => r.leaf)).toHaveLength(2);
    expect(new Set(worker.requests.map((r) => r.leaf)).size).toBe(2);
    expect(chain.balance(CFG.ustry, ENTRY)).toBe(3n * UNIT);
    expect(chain.balance(CFG.usdc, CAMP)).toBe(0n);
  });
});

/** Makes the fake's classic submit apply a conversion (strict-send XLM -> USDC at `destMin`), fee 1,000 stroops. */
function applyConversions(chain: FakeChain): void {
  chain.submit = (tx) => {
    const op = (tx as Transaction).operations[0];
    if (op?.type !== "pathPaymentStrictSend") return Promise.resolve({ hash: "classic" });
    chain.xlm -= toUnits(op.sendAmount) + 1_000n;
    chain.set(CFG.usdc, ENTRY, chain.balance(CFG.usdc, ENTRY) + toUnits(op.destMin));
    return Promise.resolve({ hash: "conversion" });
  };
}

describe("a deposit below the room under the cap is swept", () => {
  // Minimum balance of the fake account: (2 + 2 subentries) x 0.5 = 2 XLM.
  const MIN = 2n * UNIT;

  it("converts the XLM it can, then sweeps the USDC into the camp", async () => {
    const chain = new FakeChain();
    applyConversions(chain);
    // 4 XLM above the float and the conversion's allowance; the target needs 10.
    chain.xlm = MIN + FEE_FLOAT + conversionAllowance("testnet") + 4n * UNIT;
    chain.classicQuote = 2n * UNIT;
    const { w } = wallet(chain);
    const r = await w.convertAndSweep(CAMP);
    expect(r.convert).toBe("conversion");
    expect(r.skipped).toBeNull();
    expect(sweeps(chain)).toHaveLength(1);
    expect(chain.balance(CFG.usdc, CAMP)).toBe(percentOf(2n * UNIT, 99n));
    expect(chain.balance(CFG.usdc, ENTRY)).toBe(0n);
    // The float is untouched by the conversion's fee.
    expect(chain.xlm - MIN - FEE_FLOAT).toBe(SWEEP_FEE.testnet);
  });

  it("a wallet left 100 stroops short of the old allowance recovers on the next poll", async () => {
    const chain = new FakeChain();
    applyConversions(chain);
    // Testnet entry GABJA6SZ... after its conversions: 4.5999900 XLM with 1 subentry.
    chain.xlm = MIN + FEE_FLOAT + UNIT / 10n - 100n;
    chain.set(CFG.usdc, ENTRY, 40n * UNIT);
    const { w } = wallet(chain);
    const r = await w.convertAndSweep(CAMP);
    expect(r.sweep).not.toBeNull();
    expect(chain.balance(CFG.usdc, CAMP)).toBe(40n * UNIT);
  });

  it("still keeps the float: no sweep without the sweep's fee bound above it", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT + SWEEP_FEE.testnet - 1n;
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    const { w } = wallet(chain);
    expect((await w.convertAndSweep(CAMP)).sweep).toBeNull();
    expect(sweeps(chain)).toHaveLength(0);
  });
});

describe("entry wallet bonds on mainnet come from the trustline", () => {
  it("reads 0 without a trustline instead of an asset-contract error", async () => {
    const chain = new FakeChain();
    chain.ustryTrustline = false;
    chain.read = () => Promise.reject(new Error("HostError: Error(Contract, #13)"));
    const { w } = wallet(chain, { network: "mainnet" });
    expect(await w.entryBondBalance()).toBe(0n);
  });

  it("reads the trustline's balance on mainnet and the contract on testnet", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 7n * UNIT);
    expect(await wallet(chain, { network: "mainnet" }).w.entryBondBalance()).toBe(7n * UNIT);
    chain.ustryTrustline = false;
    expect(await wallet(chain, { network: "testnet" }).w.entryBondBalance()).toBe(7n * UNIT);
  });

  it("a mainnet take-out without the trustline is refused before any signature", async () => {
    const chain = new FakeChain();
    chain.ustryTrustline = false;
    chain.set(CFG.ustry, CAMP, 2n * UNIT);
    const worker = recordingKeyWorker();
    const { w } = wallet(chain, { network: "mainnet", signDigest: worker.sign });
    const plan = await w.quoteTakeOut(CAMP, false);
    await expect(w.takeOut(CAMP, plan)).rejects.toThrow(/cannot receive USTRY/);
    expect(worker.requests).toHaveLength(0);
  });
});

describe("an issuer's freeze", () => {
  const setup = () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, CAMP, 5n * UNIT);
    chain.set(CFG.usdc, CAMP, 2n * UNIT);
    const worker = recordingKeyWorker();
    return { chain, w: wallet(chain, { network: "mainnet", signDigest: worker.sign }).w };
  };

  it("on the camp's bonds leaves them there and still takes the USDC out", async () => {
    const { chain, w } = setup();
    chain.frozen.add(`${CFG.ustry}/${CAMP}`);
    const plan = await w.quoteTakeOut(CAMP, true);
    expect(plan).toMatchObject({
      bonds: 0n,
      fuel: 2n * UNIT,
      sell: false,
      signatures: 1,
      frozen: { bonds: 5n * UNIT, fuel: 0n },
    });
    const done = await w.takeOut(CAMP, plan);
    expect(done).toMatchObject({ bondsOut: null, sale: null });
    expect(done.fuelOut).not.toBeNull();
    expect(chain.balance(CFG.ustry, CAMP)).toBe(5n * UNIT);
    expect(chain.balance(CFG.usdc, CAMP)).toBe(0n);
  });

  it("on the camp's USDC still takes the bonds out", async () => {
    const { chain, w } = setup();
    chain.frozen.add(`${CFG.usdc}/${CAMP}`);
    const plan = await w.quoteTakeOut(CAMP, false);
    expect(plan).toMatchObject({ bonds: 5n * UNIT, fuel: 0n, frozen: { fuel: 2n * UNIT } });
  });

  it("on the entry wallet's bonds keeps them in the camp", async () => {
    const { chain, w } = setup();
    chain.frozen.add(`${CFG.ustry}/${ENTRY}`);
    expect(await w.frozenAssets(CAMP)).toEqual({ bonds: true, fuel: false });
    // A transfer to another address does not pass through the entry wallet.
    expect(await w.frozenAssets(CAMP, false)).toEqual({ bonds: false, fuel: false });
  });

  it("on everything the camp holds says so and signs nothing", async () => {
    const { chain, w } = setup();
    chain.frozen.add(`${CFG.ustry}/${CAMP}`).add(`${CFG.usdc}/${CAMP}`);
    await expect(w.quoteTakeOut(CAMP, true)).rejects.toThrow(/issuer has frozen/);
  });
});

describe("a failed sale says why", () => {
  const setup = () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 3n * UNIT);
    return chain;
  };

  it("a network failure is not a price miss; the bonds stay and the offer remains", async () => {
    const chain = setup();
    chain.gate = () => Promise.reject(new TypeError("Failed to fetch"));
    const r = await wallet(chain).w.sell(UNIT, UNIT / 2n);
    expect(r).toMatchObject({ sold: false, reason: "failed", error: "Failed to fetch" });
    expect(r.sold ? null : r.offer?.bonds).toBe(UNIT);
    expect(chain.balance(CFG.ustry, ENTRY)).toBe(3n * UNIT);
  });

  it("the pool's out_min refusal (#2006) is a price miss", async () => {
    const chain = setup();
    chain.gate = () =>
      Promise.reject(new Error("simulation failed: HostError: Error(Contract, #2006)"));
    expect(await wallet(chain).w.sell(UNIT, UNIT / 2n)).toMatchObject({
      sold: false,
      reason: "price",
    });
  });

  it("a quote below the minimum is a price miss without trying", async () => {
    const chain = setup();
    chain.poolQuote = (b) => b / 4n;
    expect(await wallet(chain).w.sell(UNIT, UNIT / 2n)).toMatchObject({
      sold: false,
      reason: "price",
    });
    expect(swaps(chain)).toHaveLength(0);
  });

  it("bonds that left after a failed send may have sold: unknown, not failed", async () => {
    const chain = setup();
    chain.gate = () => {
      chain.set(CFG.ustry, ENTRY, 2n * UNIT);
      return Promise.reject(new Error("transaction ab ended NOT_FOUND"));
    };
    expect(await wallet(chain).w.sell(UNIT, UNIT / 2n)).toMatchObject({
      sold: false,
      reason: "unknown",
    });
  });

  it("a swap that failed on chain with the pool's 2006 is a price miss", async () => {
    const chain = setup();
    // The price moved between the simulation and the ledger (testnet
    // transaction 2279be98...ff35e failed this way).
    chain.gate = () => Promise.reject(new TransactionFailedError("ab".repeat(32), false, [2006]));
    const r = await wallet(chain).w.sell(UNIT, UNIT / 2n);
    expect(r).toMatchObject({ sold: false, reason: "price" });
    expect(r.sold ? null : r.offer?.bonds).toBe(UNIT);
  });

  it("a swap that failed on chain for another reason is not a price miss", async () => {
    const chain = setup();
    chain.gate = () => Promise.reject(new TransactionFailedError("ab".repeat(32), false, [10]));
    expect(await wallet(chain).w.sell(UNIT, UNIT / 2n)).toMatchObject({
      sold: false,
      reason: "failed",
    });
  });

  it("isPoolPriceRefusal reads the pool's 2006 from a simulation or a failed transaction", () => {
    expect(isPoolPriceRefusal(new Error("HostError: Error(Contract, #2006)"))).toBe(true);
    expect(isPoolPriceRefusal(new Error("HostError: Error(Contract, #2005)"))).toBe(false);
    expect(isPoolPriceRefusal(new TransactionFailedError("ab"))).toBe(false);
    expect(isPoolPriceRefusal(new TransactionFailedError("ab", false, [2006]))).toBe(true);
    expect(isPoolPriceRefusal(new TransactionFailedError("ab", false, [10, 2006]))).toBe(false);
    expect(isPoolPriceRefusal("Error(Contract, #2006)")).toBe(false);
  });
});

describe("a pending owner request the UI can read and the hold", () => {
  const transferArgs = (token: string, amount: bigint) =>
    calls.transfer(token, CAMP, ENTRY, amount).args.map((a) => a.toXdr("base64"));

  it("returns what is waiting and until which ledger", async () => {
    const chain = new FakeChain();
    const { w, store } = wallet(chain);
    const call = { contract: CFG.ustry, method: "transfer", args: transferArgs(CFG.ustry, UNIT) };
    await store.savePending({
      entry: { leaf: 5, expiration: chain.ledger + 30, auth: ["x"], call },
      expiredUnlanded: 0,
    });
    const p = await w.pendingOwnerCall(CAMP);
    expect(p).toMatchObject({ call, leaf: 5, expiration: chain.ledger + 30, published: false });
    // About 30 ledgers of 5 s from now.
    expect(Math.abs((p?.expiresAt ?? 0) - Date.now() - 150_000)).toBeLessThan(5_000);
  });

  it("a take-out whose bond transfer expired unlanded clears the exit hold", async () => {
    const chain = new FakeChain();
    const { w, store } = wallet(chain);
    const call = { contract: CFG.ustry, method: "transfer", args: transferArgs(CFG.ustry, UNIT) };
    await store.savePending({
      entry: { leaf: 5, expiration: chain.ledger - 1, auth: ["x"], call },
      expiredUnlanded: 0,
    });
    await store.saveHold({
      since: 1,
      reason: "takeout",
      pendingSale: { bonds: UNIT, atLeast: UNIT / 2n, baseline: 0n },
    });
    expect(await w.pendingOwnerCall(CAMP)).toBeNull();
    expect(await store.loadHold()).toBeNull();
    expect((await store.loadPending()).expiredUnlanded).toBe(1);
  });

  it("an expired bond transfer keeps the hold, without its sale, while earlier proceeds are in the entry wallet", async () => {
    for (const [token, amount] of [
      [CFG.usdc, 3n * UNIT], // an earlier take-out sold to USDC
      [CFG.ustry, UNIT], // an earlier take-out kept as bonds
    ] as const) {
      const chain = new FakeChain();
      chain.set(token, ENTRY, amount);
      const { w, store } = wallet(chain);
      const call = {
        contract: CFG.ustry,
        method: "transfer",
        args: transferArgs(CFG.ustry, 2n * UNIT),
      };
      await store.savePending({
        entry: { leaf: 7, expiration: chain.ledger - 1, auth: ["x"], call },
        expiredUnlanded: 0,
      });
      await store.saveHold({
        since: 1,
        reason: "takeout",
        pendingSale: {
          bonds: 2n * UNIT,
          atLeast: UNIT,
          baseline: token === CFG.ustry ? amount : 0n,
        },
      });
      expect(await w.pendingOwnerCall(CAMP)).toBeNull();
      expect(await store.loadHold()).toEqual({ since: 1, reason: "takeout" });
    }
  });

  it("keeps the hold when an expired fuel transfer leaves taken-out money in the entry wallet", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 2n * UNIT); // the bonds of the same take-out landed
    const { w, store } = wallet(chain);
    const call = { contract: CFG.usdc, method: "transfer", args: transferArgs(CFG.usdc, UNIT) };
    await store.savePending({
      entry: { leaf: 6, expiration: chain.ledger - 1, auth: ["x"], call },
      expiredUnlanded: 0,
    });
    await store.saveHold({ since: 1, reason: "sale" });
    await w.pendingOwnerCall(CAMP);
    expect(await store.loadHold()).not.toBeNull();
  });
});

describe("entry bonds: sell now, or move back into camp", () => {
  it("offers every bond the entry wallet holds, from its live balance", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 4n * UNIT);
    const { w } = wallet(chain);
    expect(await w.entryBondOffer()).toEqual({
      offer: { bonds: 4n * UNIT, atLeast: (4n * UNIT * 995n) / 1000n },
      unread: false,
    });
    chain.set(CFG.ustry, ENTRY, 0n);
    expect(await w.entryBondOffer()).toBeNull();
  });

  it("tells a market that could not be read from one that has no route", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 20n * UNIT);
    const { w } = wallet(chain, { network: "mainnet" });
    chain.classicQuote = null; // no route, and both markets answered
    expect((await w.entryBondOffer())?.unread).toBe(false);
    chain.pathsDown = true;
    expect(await w.entryBondOffer()).toEqual({
      offer: { bonds: 20n * UNIT, atLeast: (199n * UNIT) / 10n },
      unread: true,
    });
    chain.pathsDown = false;
    chain.classicQuote = 10n * UNIT;
    chain.poolQuote = () => null;
    expect(await w.entryBondOffer()).toEqual({
      offer: { bonds: 20n * UNIT, atLeast: (995n * UNIT) / 100n },
      unread: true,
    });
    chain.pathsDown = true;
    expect(await w.entryBondOffer()).toEqual({ offer: null, unread: true });
  });

  it("sells through the better market, also when the other one would do", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 40n * UNIT);
    chain.classicQuote = 10n * UNIT;
    chain.poolQuote = () => 21n * UNIT; // the pool has recovered since the offer of $9.95
    const { w } = wallet(chain, { network: "mainnet" });
    const offer = { bonds: 20n * UNIT, atLeast: (995n * UNIT) / 100n };
    expect(await w.sellNow(offer)).toMatchObject({ sold: true, usdc: 21n * UNIT });
    expect(chain.submitted).toHaveLength(0);
    chain.classicQuote = 22n * UNIT;
    expect(await w.sellNow(offer)).toMatchObject({ sold: true, hash: "classic" });
    expect(swaps(chain)).toHaveLength(1);
  });

  it("tries the other market when the better one refused the price, and only then", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 40n * UNIT);
    chain.classicQuote = 20n * UNIT;
    chain.poolQuote = () => 21n * UNIT;
    chain.gate = () => Promise.reject(new TransactionFailedError("ab".repeat(32), false, [2006]));
    const { w } = wallet(chain, { network: "mainnet" });
    expect(await w.sell(20n * UNIT, 15n * UNIT)).toMatchObject({ sold: true, hash: "classic" });
    chain.gate = () => Promise.reject(new Error("timeout"));
    expect(await w.sell(20n * UNIT, 15n * UNIT)).toMatchObject({ sold: false, reason: "failed" });
    expect(chain.submitted).toHaveLength(1);
  });

  it("sells on the classic market when the better pool cannot be used", async () => {
    const setup = () => {
      const chain = new FakeChain();
      chain.set(CFG.ustry, ENTRY, 40n * UNIT);
      chain.classicQuote = 20n * UNIT;
      chain.poolQuote = () => 21n * UNIT;
      return chain;
    };
    const refused = [
      new TransactionFailedError("ab".repeat(32), false, [205]),
      new Error("send failed (ERROR) for abab txInsufficientBalance"),
    ];
    for (const error of refused) {
      const chain = setup();
      chain.gate = () => Promise.reject(error);
      const { w } = wallet(chain, { network: "mainnet" });
      expect(await w.sell(20n * UNIT, 15n * UNIT)).toMatchObject({ sold: true, hash: "classic" });
    }
    // Before anything is signed, whatever went wrong moved nothing.
    const chain = setup();
    chain.invokeWith = () =>
      Promise.reject(new Error("simulation failed: HostError: Error(Contract, #205)"));
    const { w } = wallet(chain, { network: "mainnet" });
    expect(await w.sell(20n * UNIT, 15n * UNIT)).toMatchObject({ sold: true, hash: "classic" });
    // A send whose answer was lost may have landed: the bonds are not sold twice.
    for (const text of ["Failed to fetch", "send failed (TRY_AGAIN_LATER) for abab"]) {
      const lost = setup();
      lost.gate = () => Promise.reject(new Error(text));
      const sale = await wallet(lost, { network: "mainnet" }).w.sell(20n * UNIT, 15n * UNIT);
      expect(sale).toMatchObject({ sold: false, reason: "failed" });
      expect(lost.submitted).toHaveLength(0);
    }
  });

  it("moves every bond back into the own camp and ends a hold with nothing left", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 4n * UNIT);
    const { w, store } = wallet(chain);
    await store.saveHold({
      since: 1,
      reason: "takeout",
      pendingSale: { bonds: 4n * UNIT, atLeast: null, baseline: 0n },
    });
    const r = await w.moveBondsToCamp(CAMP);
    expect(r.bonds).toBe(4n * UNIT);
    expect(chain.balance(CFG.ustry, CAMP)).toBe(4n * UNIT);
    expect(chain.balance(CFG.ustry, ENTRY)).toBe(0n);
    expect(await store.loadHold()).toBeNull();
    await expect(w.moveBondsToCamp(CAMP)).rejects.toThrow(/holds no bonds/);
    await expect(w.moveBondsToCamp(contract())).rejects.toThrow(/Not this key's camp/);
  });

  it("keeps the hold, without the sale, while USDC is still in the entry wallet", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, UNIT);
    chain.set(CFG.usdc, ENTRY, UNIT);
    const { w, store } = wallet(chain);
    await store.saveHold({
      since: 1,
      reason: "takeout",
      pendingSale: { bonds: UNIT, atLeast: null, baseline: 0n },
    });
    await w.moveBondsToCamp(CAMP);
    expect(await store.loadHold()).toEqual({ since: 1, reason: "takeout" });
  });
});

describe("what a send to an exchange moves and what stays", () => {
  const MIN = 2n * UNIT;

  it("As USDC: the XLM above reserve and float, and all USDC; reserve, float and bonds stay", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT + 10n * UNIT;
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    chain.set(CFG.ustry, ENTRY, UNIT);
    const p = await wallet(chain).w.previewExchangeSend(false);
    expect(p).toEqual({
      sent: { xlm: 10n * UNIT, usdc: 5n * UNIT },
      reaches: { xlm: 10n * UNIT, usdc: 5n * UNIT },
      stays: { xlm: MIN + FEE_FLOAT, surplus: 0n, bonds: UNIT },
      anything: true,
      route: true,
    });
  });

  it("As XLM: 98% of the quote reaches the exchange, the rest of it stays", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT + 10n * UNIT;
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    chain.classicQuote = 20n * UNIT;
    const p = await wallet(chain).w.previewExchangeSend(true);
    expect(p.reaches).toEqual({ xlm: 10n * UNIT + (20n * UNIT * 98n) / 100n, usdc: 0n });
    expect(p.stays.surplus).toBe((20n * UNIT * 2n) / 100n);
  });

  it("says when there is nothing to send, without throwing", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT;
    const p = await wallet(chain).w.previewExchangeSend(true);
    expect(p.anything).toBe(false);
    expect(p.stays.xlm).toBe(MIN + FEE_FLOAT);
  });
});

describe("the RPC server's authorization is never signed unchecked", () => {
  const thief = Keypair.random().publicKey();
  const theft = (token: string) => {
    const call = calls.transfer(token, CAMP, thief, 5n * UNIT);
    return new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(call.contract).toScAddress(),
          functionName: call.method,
          args: call.args,
        }),
      ),
      subInvocations: [],
    });
  };
  const lies = [
    // Another call than the one on the sign sheet.
    () => theft(CFG.usdc),
    // The right call with a transfer hidden under it.
    (e: xdr.SorobanAuthorizationEntry) =>
      new xdr.SorobanAuthorizedInvocation({
        function: e.rootInvocation.function,
        subInvocations: [theft(CFG.usdc), theft(CFG.ustry)],
      }),
  ];

  it("a swapped or padded request is refused: no signature, no leaf, nothing sent", async () => {
    for (const lie of lies) {
      const chain = new FakeChain();
      chain.recordAs = (e) => [
        new xdr.SorobanAuthorizationEntry({ credentials: e.credentials, rootInvocation: lie(e) }),
      ];
      const worker = recordingKeyWorker();
      const { w, store } = wallet(chain, { signDigest: worker.sign });
      await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toThrow(
        "The Stellar server asked to sign something else than this request. Nothing was signed.",
      );
      expect(worker.requests).toHaveLength(0);
      expect(chain.simulations).toBe(1);
      expect((await store.loadPending()).entry).toBeNull();
      // The scripts' and the keeper's path refuses it too.
      let signs = 0;
      await expect(
        submitCampCallWith(
          chain as unknown as Chain,
          signer,
          calls.revokeKeeper(CAMP),
          CAMP,
          (entry) => {
            signs++;
            return Promise.resolve(entry);
          },
        ),
      ).rejects.toThrow("Nothing was signed.");
      expect(signs).toBe(0);
    }
  });

  it("the signed entry has a nonce of its own, not the server's", async () => {
    const chain = new FakeChain();
    const { w } = wallet(chain, { signDigest: recordingKeyWorker().sign });
    await w.ownerCall(CAMP, calls.revokeKeeper(CAMP));
    expect([...chain.usedNonces]).toHaveLength(1);
    expect(chain.usedNonces.has("1")).toBe(false);
  });

  it("a ledger far ahead of Horizon's is refused before a leaf is used", async () => {
    const chain = new FakeChain();
    chain.namedLedger = 3_000_100;
    const worker = recordingKeyWorker();
    const { w, store } = wallet(chain, { signDigest: worker.sign });
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toThrow(
      "Stellar's servers disagree on the latest ledger. Nothing was signed.",
    );
    expect(worker.requests).toHaveLength(0);
    expect((await store.loadPending()).entry).toBeNull();
    let signs = 0;
    await expect(
      submitCampCallWith(
        chain as unknown as Chain,
        signer,
        calls.revokeKeeper(CAMP),
        CAMP,
        (entry) => {
          signs++;
          return Promise.resolve(entry);
        },
      ),
    ).rejects.toThrow("Nothing was signed.");
    expect(signs).toBe(0);
    // A few ledgers ahead is Horizon's usual lag.
    chain.namedLedger = chain.ledger + 5;
    expect((await w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).leaf).toBeGreaterThan(0);
  });

  it("another camp address from the server moves nothing", async () => {
    const chain = new FakeChain();
    chain.predicted = contract();
    chain.set(CFG.usdc, ENTRY, 8n * UNIT);
    const { w } = wallet(chain);
    await expect(w.predictedCamp()).rejects.toThrow("wrong camp address");
    await expect(w.convertAndSweep(chain.predicted)).rejects.toThrow("wrong camp address");
    expect(sweeps(chain)).toHaveLength(0);
  });
});

/** Applies an exchange send: the USDC leaves, the conversion pays `quote`, the payment goes. */
function applySend(chain: FakeChain, tx: unknown, quote: bigint): void {
  const hash = `tx-${String(chain.submitted.length)}`;
  for (const op of (tx as Transaction).operations) {
    // Horizon's record of the operation, as it names the fields.
    const record = {
      paging_token: String(1_000 + chain.operations.length),
      transaction_hash: hash,
      from: ENTRY,
      asset_type: "native",
    };
    if (op.type === "pathPaymentStrictSend") {
      chain.set(CFG.usdc, ENTRY, chain.balance(CFG.usdc, ENTRY) - toUnits(op.sendAmount));
      chain.xlm += quote;
      chain.operations.unshift({
        ...record,
        type: "path_payment_strict_send",
        to: op.destination,
        amount: decimal(quote),
        destination_min: op.destMin,
      });
    } else if (op.type === "payment") {
      chain.xlm -= toUnits(op.amount);
      chain.operations.unshift({
        ...record,
        type: "payment",
        to: op.destination,
        amount: op.amount,
      });
    }
  }
}

describe("As XLM to an exchange", () => {
  const MIN = 2n * UNIT;
  const setup = () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT + 10n * UNIT;
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    chain.classicQuote = 40n * UNIT;
    return chain;
  };
  const send = (w: EntryWallet) =>
    w.sendToExchange({ destination: EXCHANGE, memo: "123", noMemo: false, asXlm: true });
  const refused = (codes: object) =>
    Object.assign(new Error("400"), {
      response: { status: 400, data: { extras: { result_codes: codes } } },
    });

  it("is one plain payment to the exchange, with the memo; the margin stays", async () => {
    const chain = setup();
    chain.submit = (tx) => {
      applySend(chain, tx, 40n * UNIT);
      return Promise.resolve({ hash: "sent" });
    };
    const { w } = wallet(chain);
    const r = await send(w);
    expect(chain.submitted).toHaveLength(1);
    const tx = chain.submitted[0] as Transaction;
    const toExchange = tx.operations.filter(
      (o) => "destination" in o && o.destination === EXCHANGE,
    );
    expect(toExchange.map((o) => o.type)).toEqual(["payment"]);
    expect(toExchange[0]).toMatchObject({ amount: "49.2000000" }); // 10 + 98% of 40
    expect(tx.operations[0]).toMatchObject({
      ...{ type: "pathPaymentStrictSend", destination: ENTRY, destMin: "39.2000000" },
    });
    expect(tx.memo.value).toBe("123");
    expect(r.paid).toEqual({ xlm: 492_000_000n, usdc: 0n });
    expect(chain.xlm).toBe(MIN + FEE_FLOAT + 8_000_000n);
  });

  it("a lost answer is never sent again and never says that nothing was sent", async () => {
    const chain = setup();
    chain.submit = (tx) => {
      if (chain.submitted.length === 1) {
        applySend(chain, tx, 40n * UNIT); // it landed, and Horizon answers 504
        return Promise.reject(Object.assign(new Error("504"), { response: { status: 504 } }));
      }
      return Promise.reject(refused({ transaction: "tx_failed", operations: ["op_underfunded"] }));
    };
    const { w } = wallet(chain);
    const failure = await send(w).catch((e: unknown) => e);
    expect(chain.submitted).toHaveLength(1);
    expect(failure).toBeInstanceOf(MaybeLandedError);
    expect((failure as Error).message).not.toMatch(/Nothing was/);
    // The hash finds it once Horizon has it.
    const { hash } = failure as MaybeLandedError;
    expect(await w.landedAfterAll(hash, 1)).toBeNull();
    chain.onLedger.set(hash, true);
    expect(await w.landedAfterAll(hash, 1)).toBe(true);
  });

  it("the margin it leaves is not converted and swept back into the camp", async () => {
    const chain = setup();
    chain.set(CFG.usdc, ENTRY, 50n * UNIT);
    chain.classicQuote = 230n * UNIT;
    chain.submit = (tx) => {
      applySend(chain, tx, 230n * UNIT);
      return Promise.resolve({ hash: "sent" });
    };
    const { w, store } = wallet(chain, {
      network: "mainnet",
      xlm: () => Promise.resolve({ nav7: 2_173_913n, timestamp: now() - 60 }),
    });
    await store.saveHold({ since: 1, reason: "takeout" });
    await send(w);
    expect(await store.loadHold()).toBeNull();
    const margin = 46_000_000n; // 2% of 230
    expect(chain.xlm).toBe(MIN + FEE_FLOAT + margin);

    // The next unlock, also on a device that knows nothing of the send.
    chain.classicQuote = UNIT;
    chain.submitted.length = 0;
    applyConversions(chain);
    const fresh = wallet(chain, { network: "mainnet" }).w;
    // The app says that wood is being carried only when this is called.
    const moving = vi.fn();
    for (const next of [w, fresh]) {
      expect(await next.convertAndSweep(CAMP, null, moving)).toMatchObject({
        convert: null,
        sweep: null,
      });
    }
    expect(moving).not.toHaveBeenCalled();
    expect(chain.submitted).toHaveLength(0);
    expect(sweeps(chain)).toHaveLength(0);
    // A later deposit converts, without the margin.
    chain.xlm += 5n * UNIT;
    expect((await fresh.convertAndSweep(CAMP, null, moving)).convert).toBe("conversion");
    expect(moving).toHaveBeenCalled();
    const [op] = (chain.submitted[0] as Transaction)
      .operations as Operation.PathPaymentStrictSend[];
    expect(toUnits(op?.sendAmount ?? "0")).toBe(5n * UNIT - conversionAllowance("mainnet"));
  });

  it("a send that landed is reported as sent when the account cannot be read after it", async () => {
    const chain = setup();
    chain.submit = (tx) => {
      applySend(chain, tx, 40n * UNIT);
      chain.accountError = Object.assign(new Error("503"), { response: { status: 503 } });
      return Promise.resolve({ hash: "landed" });
    };
    const { w, store } = wallet(chain);
    await store.saveHold({ since: 1, reason: "takeout" });
    expect((await send(w)).hash).toBe("landed");
    expect(chain.submitted).toHaveLength(1);
    expect(await store.loadHold()).not.toBeNull();
  });

  it("a send found on the ledger after a lost answer ends the hold, a failed one does not", async () => {
    for (const landed of [true, false]) {
      const chain = setup();
      chain.submit = (tx) => {
        applySend(chain, tx, 40n * UNIT);
        return Promise.reject(Object.assign(new Error("504"), { response: { status: 504 } }));
      };
      const { w, store } = wallet(chain);
      await store.saveHold({ since: 1, reason: "takeout" });
      const { hash } = (await send(w).catch((e: unknown) => e)) as MaybeLandedError;
      expect(await store.loadHold()).not.toBeNull();
      chain.onLedger.set(hash, landed);
      expect(await w.landedAfterAll(hash, 1)).toBe(landed);
      expect((await store.loadHold()) === null).toBe(landed);
    }
  });

  it("a refusal is tried once more, with the amounts of then", async () => {
    const chain = setup();
    chain.submit = (tx) => {
      if (chain.submitted.length === 1) {
        chain.set(CFG.usdc, ENTRY, 8n * UNIT); // the fuel transfer shows up meanwhile
        return Promise.reject(refused({ transaction: "tx_bad_seq" }));
      }
      applySend(chain, tx, 40n * UNIT);
      return Promise.resolve({ hash: "sent" });
    };
    const { w } = wallet(chain);
    expect((await send(w)).sent.usdc).toBe(8n * UNIT);
    expect(chain.balance(CFG.usdc, ENTRY)).toBe(0n);
    expect(chain.submitted).toHaveLength(2);
  });

  it("is refused when the second source does not confirm the quote", async () => {
    // 40 XLM for 5 USDC is 0.125 a piece; the second source says 0.11.
    const price = (nav7: bigint) => () => Promise.resolve({ nav7, timestamp: now() - 60 });
    for (const xlm of [price(1_100_000n), () => Promise.reject(new Error("down"))]) {
      const chain = setup();
      const { w } = wallet(chain, { xlm });
      await expect(send(w)).rejects.toThrow("Nothing was converted or sent.");
      expect(chain.submitted).toHaveLength(0);
    }
    const chain = setup();
    await send(wallet(chain, { xlm: price(1_250_000n) }).w);
    expect(chain.submitted).toHaveLength(1);
  });
});

describe("the automatic conversion's price", () => {
  // The fake's strict-receive quote: the target costs 10 XLM.
  const at =
    (nav7: bigint, age = 60) =>
    () =>
      Promise.resolve({ nav7, timestamp: now() - age });

  it("converts nothing when Horizon's quote is far from the second source, or that is stale", async () => {
    for (const xlm of [at(1_100_000n), at(2_000_000n, 7_200)]) {
      const chain = new FakeChain();
      chain.classicQuote = 2n * UNIT; // 10 XLM -> 2 USDC: 0.2 a piece
      const { w } = wallet(chain, { xlm });
      await expect(w.convertAndSweep(CAMP)).rejects.toThrow("Nothing was converted or sent.");
      expect(chain.submitted).toHaveLength(0);
    }
  });

  it("still sweeps the USDC that waits, and converts at a confirmed price", async () => {
    const chain = new FakeChain();
    chain.classicQuote = 2n * UNIT;
    chain.set(CFG.usdc, ENTRY, 3n * UNIT);
    const r = await wallet(chain, { xlm: at(1_100_000n) }).w.convertAndSweep(CAMP);
    expect(r.convert).toBeNull();
    expect(r.sweep).not.toBeNull();
    expect(chain.balance(CFG.usdc, CAMP)).toBe(3n * UNIT);

    const good = new FakeChain();
    good.classicQuote = 2n * UNIT;
    applyConversions(good);
    const { w } = wallet(good, { xlm: at(1_990_000n) });
    expect((await w.convertAndSweep(CAMP)).convert).toBe("conversion");
  });
});

describe("an amount too small to carry", () => {
  // At a few units of 0.0000001 USDC a quote is mostly rounding, so no second source confirms it.
  const xlm = () => Promise.resolve({ nav7: 1_168_711n, timestamp: now() - 60 });

  it("a full account tries nothing, and says nothing about the price", async () => {
    const chain = new FakeChain();
    chain.classicQuote = 15n;
    chain.set(CFG.usdc, CAMP, CAMP_CAP.testnet - 15n);
    const { w } = wallet(chain, { xlm });
    expect(await w.convertAndSweep(CAMP)).toEqual({
      convert: null,
      sweep: null,
      skipped: "overCap",
    });
    expect(chain.submitted).toHaveLength(0);
    expect(chain.pathCalls).toBe(0);
  });

  it("says why USDC waits beside a full account", async () => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, CAMP, CAMP_CAP.testnet - 15n);
    chain.set(CFG.usdc, ENTRY, 3n * UNIT);
    expect((await wallet(chain, { xlm }).w.convertAndSweep(CAMP)).skipped).toBe("overCap");
    expect(chain.submitted).toHaveLength(0);
    expect(sweeps(chain)).toHaveLength(0);
  });

  it("a tiny quote for real money is still refused aloud", async () => {
    const chain = new FakeChain();
    chain.classicQuote = 15n; // 10 XLM for 0.0000015 USDC
    await expect(wallet(chain, { xlm }).w.convertAndSweep(CAMP)).rejects.toThrow(
      "Two sources disagree on the XLM price.",
    );
    expect(chain.submitted).toHaveLength(0);
  });
});

describe("Horizon a ledger behind the RPC server", () => {
  it("the sale after a mainnet take-out waits for the bonds to show", async () => {
    vi.useFakeTimers();
    try {
      const chain = new FakeChain();
      chain.set(CFG.ustry, CAMP, 10n * UNIT);
      chain.set(CFG.usdc, CAMP, 3n * UNIT);
      chain.poolQuote = (b) => (b * NAV) / UNIT;
      const { w } = wallet(chain, {
        network: "mainnet",
        signDigest: recordingKeyWorker().sign,
        nav: () => Promise.resolve({ nav7: NAV, timestamp: now() - 60 }),
      });
      const plan = await w.quoteTakeOut(CAMP, true);
      const before = new Map(chain.balances);
      chain.beforeApply = () => {
        // Horizon shows the balances of before for its next two reads.
        if (chain.ownerSent.length === 0) chain.behind = { reads: 2, balances: before };
      };
      const done = w.takeOut(CAMP, plan);
      await vi.runAllTimersAsync();
      const r = await done;
      expect(r.sale?.sold).toBe(true);
      expect(r.fuelOut).not.toBeNull();
      expect(chain.balance(CFG.usdc, CAMP)).toBe(0n);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after a bounded wait and says so", async () => {
    vi.useFakeTimers();
    try {
      const chain = new FakeChain();
      chain.behind = { reads: 1_000, balances: new Map() };
      const { w } = wallet(chain);
      w.landed(chain.ledger);
      const read = expect(w.account()).rejects.toThrow("Horizon server is behind");
      await vi.runAllTimersAsync();
      await read;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a fee known only after signing", () => {
  const setup = () => {
    const chain = new FakeChain();
    chain.fees = { recording: 1_000_000n, enforce: 130_000_000n }; // 13 XLM once verifiers are restored
    chain.xlm = 2n * UNIT + 5n * UNIT; // 5 XLM above the reserve
    const worker = recordingKeyWorker();
    return { chain, worker, ...wallet(chain, { signDigest: worker.sign }) };
  };

  it("names the XLM to add, sends nothing, and the same request goes through after", async () => {
    const { chain, worker, w, store } = setup();
    const failure = await w.ownerCall(CAMP, calls.revokeKeeper(CAMP)).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(FeeShortError);
    expect((failure as Error).message).toBe(
      "Add at least 8.01 XLM to your entry wallet for the fee, then try again. Nothing was sent.",
    );
    expect(chain.ownerSent).toHaveLength(0);
    // Asked again before the XLM arrived: the same sentence, no second signature.
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toBeInstanceOf(FeeShortError);
    chain.xlm += 9n * UNIT;
    expect((await w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).resubmitted).toBe(true);
    expect(worker.requests).toHaveLength(1);
    expect(await store.loadFeeNeed()).toBeNull();
  });

  it("the automatic conversion leaves the added XLM alone until the request has landed", async () => {
    const { chain, w } = setup();
    chain.classicQuote = 2n * UNIT;
    applyConversions(chain);
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toBeInstanceOf(FeeShortError);
    chain.xlm += 9n * UNIT;
    expect((await w.convertAndSweep(CAMP)).convert).toBeNull();
    expect(chain.submitted).toHaveLength(0);
    await w.ownerCall(CAMP, calls.revokeKeeper(CAMP));
    chain.xlm += 20n * UNIT;
    expect((await w.convertAndSweep(CAMP)).convert).toBe("conversion");
  });

  it("a refusal before signing is kept too, and ends when the request turns out to have landed", async () => {
    const { chain, w, store } = setup();
    chain.fees.recording = 90_000_000n;
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toThrow(
      "Nothing was signed.",
    );
    expect(await store.loadFeeNeed()).toBe(90_000_100n);
    await store.savePending({
      entry: {
        ...{ leaf: 4, expiration: chain.ledger + 30, auth: ["x"] },
        call: { contract: CAMP, method: "revoke_keeper", args: [] },
      },
      expiredUnlanded: 0,
    });
    await expect(w.ownerCall(CAMP, calls.revokeKeeper(CAMP))).rejects.toBeInstanceOf(
      AlreadyLandedError,
    );
    expect(await store.loadFeeNeed()).toBeNull();
  });
});

describe("a network fee over the limit", () => {
  /** A camp with 5 USDC to sweep; the owner answers each fee question with `answer`. */
  const setup = (answer: boolean | (() => Promise<boolean>)) => {
    const chain = new FakeChain();
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    const asked: bigint[] = [];
    const confirmFee = (fee: bigint) => {
      asked.push(fee);
      return typeof answer === "function" ? answer() : Promise.resolve(answer);
    };
    const worker = recordingKeyWorker();
    const signDigest = worker.sign;
    return { chain, asked, worker, ...wallet(chain, { signDigest, confirmFee }) };
  };

  it("is not asked about up to 2 XLM", async () => {
    const { chain, asked, w } = setup(false);
    chain.invokeFee = 2n * UNIT;
    expect((await w.convertAndSweep(CAMP)).sweep).not.toBeNull();
    expect(asked).toEqual([]);
  });

  it("stops a sweep that is not confirmed, with the exact fee, and sends a confirmed one", async () => {
    const no = setup(false);
    no.chain.invokeFee = 410_000_123n;
    const failure = await no.w.convertAndSweep(CAMP).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(FeeHighError);
    expect((failure as Error).message).toContain("41.0000123 XLM");
    expect(no.chain.invoked).toHaveLength(0);

    const yes = setup(true);
    yes.chain.invokeFee = 410_000_123n;
    expect((await yes.w.convertAndSweep(CAMP)).sweep).not.toBeNull();
    expect(yes.asked).toEqual([410_000_123n]);
  });

  it("asks for more XLM instead when the entry wallet cannot pay it", async () => {
    const { chain, asked, w } = setup(true);
    chain.invokeFee = 60n * UNIT;
    await expect(w.convertAndSweep(CAMP)).rejects.toThrow("Add at least 12.00 XLM");
    expect(asked).toEqual([]);
  });

  it("does not send a transaction confirmed after its time limit may have passed", async () => {
    vi.useFakeTimers();
    try {
      const { chain, w } = setup(() => {
        vi.advanceTimersByTime(FEE_ANSWER_MS + 1);
        return Promise.resolve(true);
      });
      chain.invokeFee = 3n * UNIT;
      const failure = await w.convertAndSweep(CAMP).catch((e: unknown) => e);
      expect(failure).toMatchObject({ late: true });
      expect(chain.invoked).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the signed revoke waiting, and sends that same one once confirmed", async () => {
    let answer = false;
    const { chain, asked, worker, w, store } = setup(() => Promise.resolve(answer));
    chain.fees.enforce = 41n * UNIT;
    const revoke = () => w.ownerCall(CAMP, calls.revokeKeeper(CAMP));
    await expect(revoke()).rejects.toBeInstanceOf(FeeHighError);
    // Asked again: the same question, not "an earlier signature is waiting".
    await expect(revoke()).rejects.toBeInstanceOf(FeeHighError);
    expect(chain.ownerSent).toHaveLength(0);
    expect((await store.loadPending()).entry).not.toBeNull();
    // The XLM for it is kept out of the automatic conversion.
    expect(await store.loadFeeNeed()).toBe(asked[0]);
    answer = true;
    expect((await revoke()).resubmitted).toBe(true);
    expect(worker.requests).toHaveLength(1);
  });

  it("takes out both assets once confirmed", async () => {
    const { chain, asked, w } = setup(true);
    chain.set(CFG.ustry, CAMP, 10n * UNIT);
    chain.set(CFG.usdc, CAMP, 3n * UNIT);
    chain.fees.enforce = 20n * UNIT;
    chain.xlm = 100n * UNIT;
    const r = await w.takeOut(CAMP, await w.quoteTakeOut(CAMP, false));
    expect(r.bondsOut).not.toBeNull();
    expect(r.fuelOut).not.toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("a pool sale that is not confirmed goes over the classic route", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 20n * UNIT);
    chain.classicQuote = 20n * UNIT;
    chain.poolQuote = () => 21n * UNIT;
    chain.invokeFee = 5n * UNIT;
    const confirmFee = () => Promise.resolve(false);
    const { w } = wallet(chain, { network: "mainnet", confirmFee });
    expect(await w.sell(20n * UNIT, 15n * UNIT)).toMatchObject({ sold: true, hash: "classic" });
    expect(swaps(chain)).toHaveLength(0);
  });
});

describe("the NAV on mainnet", () => {
  it("is read through the wallet's own chain, not the default server", async () => {
    const chain = new FakeChain();
    chain.network = { passphrase: "Public Global Stellar Network ; September 2015" };
    chain.set(CFG.ustry, CAMP, 10n * UNIT);
    const read = chain.read.bind(chain);
    const asked: string[] = [];
    chain.read = (c, method, args) => {
      if (c !== MAINNET_REDSTONE_FEED) return read(c, method, args);
      asked.push(method);
      return Promise.resolve(
        method === "decimals" ? 7 : { price: NAV, timestamp: BigInt(now() - 60) },
      );
    };
    const elsewhere = vi.spyOn(Chain.prototype, "read").mockRejectedValue(new Error("down"));
    try {
      const { w } = wallet(chain, { network: "mainnet", ownNav: true });
      expect((await w.quoteTakeOut(CAMP, true)).atLeast).not.toBeNull();
      expect(asked).toEqual(["decimals", "lastprice"]);
      expect(elsewhere).not.toHaveBeenCalled();
    } finally {
      elsewhere.mockRestore();
    }
  });
});

describe("the exit hold around sends and sales (defect: a lost sale answer was swept back)", () => {
  it("a send keeps the hold while bonds remain", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 20n * UNIT);
    chain.set(CFG.usdc, ENTRY, 4n * UNIT);
    chain.submit = () => {
      chain.set(CFG.usdc, ENTRY, 0n);
      return Promise.resolve({ hash: "sent" });
    };
    const { w, store } = wallet(chain);
    await store.saveHold({ since: 1, reason: "takeout" });
    await w.sendToExchange({ destination: EXCHANGE, memo: "1", noMemo: false, asXlm: false });
    expect(await store.loadHold()).not.toBeNull();
  });

  it("a sale whose answer is lost holds its USDC, and keeps the sale that waits", async () => {
    const chain = new FakeChain();
    chain.set(CFG.ustry, ENTRY, 20n * UNIT);
    chain.classicQuote = 21n * UNIT;
    chain.submit = () => {
      chain.set(CFG.ustry, ENTRY, 0n);
      chain.set(CFG.usdc, ENTRY, 21n * UNIT);
      return Promise.reject(Object.assign(new Error("504"), { response: { status: 504 } }));
    };
    const { w, store } = wallet(chain, { network: "mainnet" });
    await expect(w.sell(20n * UNIT, 20n * UNIT)).rejects.toBeInstanceOf(MaybeLandedError);
    expect((await store.loadHold())?.reason).toBe("sale");
    expect((await w.convertAndSweep(CAMP)).skipped).toBe("held");
    expect(sweeps(chain)).toHaveLength(0);

    const pendingSale = { bonds: UNIT, atLeast: UNIT, baseline: 0n };
    await store.saveHold({ since: 1, reason: "takeout", pendingSale });
    chain.set(CFG.ustry, ENTRY, 20n * UNIT);
    await expect(w.sell(20n * UNIT, 20n * UNIT)).rejects.toBeInstanceOf(MaybeLandedError);
    expect((await store.loadHold())?.pendingSale).toEqual(pendingSale);
  });
});
