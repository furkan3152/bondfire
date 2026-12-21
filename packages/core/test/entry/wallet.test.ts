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
import { describe, expect, it } from "vitest";

import { signVaultEntry } from "../../src/auth.ts";
import {
  calls,
  submitCampCall,
  submitCampCallWith,
  type CampConfig,
  type ContractCall,
} from "../../src/camp.ts";
import { isFootprintMiss, type Chain, type SorobanResult, type TxSigner } from "../../src/chain.ts";
import {
  FEE_FLOAT,
  MemoryEntryStore,
  SWEEP_FEE,
  conversionAllowance,
  percentOf,
  toUnits,
  NAV_MAX_AGE,
  UNIT,
  TransactionFailedError,
  TransactionTimeError,
  type ExitHold,
  type NavReading,
} from "../../src/entry/index.ts";
import {
  EntryWallet,
  isPoolPriceRefusal,
  takeOutCalls,
  type DigestSigner,
  type EntryOwner,
} from "../../src/entry/wallet.ts";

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
const CAMP = contract();
const EXCHANGE = Keypair.random().publicKey();
const NAV = 10_834_580n;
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
  submit: (tx: unknown) => Promise<{ hash: string }> = () => Promise.resolve({ hash: "classic" });
  pathCalls = 0;
  /** `token/holder` balances their issuer froze. */
  readonly frozen = new Set<string>();
  /** Whether the entry account has a USTRY trustline (read on mainnet only). */
  ustryTrustline = true;

  readonly network = { passphrase: "Test SDF Network ; September 2015" };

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
    if (method === "predict_address") return Promise.resolve(CAMP);
    if (method === "is_vault") return Promise.resolve(a[0] === CAMP);
    if (method === "estimate_swap") {
      const q = this.poolQuote(a[2] as bigint);
      return q === null ? Promise.reject(new Error("no quote")) : Promise.resolve(q);
    }
    return Promise.reject(new Error(`unexpected read ${method}`));
  }

  async invokeWith(
    _signer: TxSigner,
    c: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<SorobanResult> {
    const a = args.map((x) => scValToNative(x) as unknown);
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
    const recorded =
      op.auth !== undefined && op.auth.length > 0
        ? op.auth
        : [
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
          ];
    return {
      ...base,
      minResourceFee: "1000",
      transactionData: new SorobanDataBuilder()
        .setReadOnly([this.footprintKey(this.poolVersion)])
        .setResourceFee(1000),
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
      if (this.authRefusal(entry) !== null) return Promise.reject(new TransactionFailedError(hash));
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
  simulateSettled = (tx: Transaction) => Promise.resolve(this.simulate(tx));

  readonly rpc = {
    getLatestLedger: () => Promise.resolve({ sequence: this.ledger }),
    getAccount: (id: string) => Promise.resolve(new Account(id, this.seq.toString())),
    simulateTransaction: (tx: Transaction) => Promise.resolve(this.simulate(tx)),
  };

  private account(id: string) {
    const units = (u: bigint) => {
      const s = u.toString().padStart(8, "0");
      return `${s.slice(0, -7)}.${s.slice(-7)}`;
    };
    return Object.assign(new Account(id, "1"), {
      subentry_count: 2,
      balances: [
        { asset_type: "native", balance: units(this.xlm) },
        {
          asset_type: "credit_alphanum4",
          asset_code: USDC.code,
          asset_issuer: USDC.issuer,
          balance: units(this.balance(CFG.usdc, id)),
          is_authorized: true,
        },
        // Mainnet USTRY is a classic asset: its balance is the trustline's.
        ...(this.ustryTrustline
          ? [
              {
                asset_type: "credit_alphanum12",
                asset_code: USTRY.code,
                asset_issuer: USTRY.issuer,
                balance: units(this.balance(CFG.ustry, id)),
                is_authorized: !this.frozen.has(`${CFG.ustry}/${id}`),
              },
            ]
          : []),
      ],
      data_attr: {},
    });
  }

  readonly horizon = {
    loadAccount: (id: string) => Promise.resolve(this.account(id)),
    operations: () => {
      const q = {
        forAccount: () => q,
        order: () => q,
        limit: () => q,
        call: () => Promise.resolve({ records: [] }),
      };
      return q;
    },
    strictSendPaths: () => ({
      call: () => {
        this.pathCalls++;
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

const owner: EntryOwner = {
  entry: ENTRY,
  mldsaPublicKey: new Uint8Array(32),
  lmsPublicKey: new Uint8Array(56),
  salt: new Uint8Array(32),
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
    signDigest?: DigestSigner;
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
      readNav: opts.nav ?? (() => Promise.resolve({ nav7: NAV, timestamp: now() - 60 })),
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
    await expect(w.sell(UNIT, UNIT)).rejects.toThrow("504");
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
    chain.beforeApply = () => {
      for (const n of ["1", "2", "3"]) chain.usedNonces.add(n);
    };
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
    chain.beforeApply = () => {
      for (const n of ["1", "2", "3"]) chain.usedNonces.add(n);
    };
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
      bonds: 4n * UNIT,
      atLeast: (4n * UNIT * 995n) / 1000n,
    });
    chain.set(CFG.ustry, ENTRY, 0n);
    expect(await w.entryBondOffer()).toBeNull();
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
      reaches: { xlmAtLeast: 10n * UNIT, xlmQuoted: 10n * UNIT, usdc: 5n * UNIT },
      stays: { xlm: MIN + FEE_FLOAT, bonds: UNIT },
      anything: true,
      route: true,
    });
  });

  it("As XLM: the USDC's XLM at the quote and at the 98% minimum", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT + 10n * UNIT;
    chain.set(CFG.usdc, ENTRY, 5n * UNIT);
    chain.classicQuote = 20n * UNIT;
    const p = await wallet(chain).w.previewExchangeSend(true);
    expect(p.reaches).toEqual({
      xlmAtLeast: 10n * UNIT + (20n * UNIT * 98n) / 100n,
      xlmQuoted: 30n * UNIT,
      usdc: 0n,
    });
  });

  it("says when there is nothing to send, without throwing", async () => {
    const chain = new FakeChain();
    chain.xlm = MIN + FEE_FLOAT;
    const p = await wallet(chain).w.previewExchangeSend(true);
    expect(p.anything).toBe(false);
    expect(p.stays.xlm).toBe(MIN + FEE_FLOAT);
  });
});
