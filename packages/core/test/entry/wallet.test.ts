/**
 * The order of the entry wallet's chain I/O (`EntryWallet`), against an
 * in-memory ledger that stands in for Soroban RPC and Horizon. Only the
 * calls these flows make are modelled; anything else throws.
 */
import { Account, Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { calls, type CampConfig } from "../../src/camp.ts";
import type { Chain, SorobanResult, TxSigner } from "../../src/chain.ts";
import {
  MemoryEntryStore,
  NAV_MAX_AGE,
  UNIT,
  type ExitHold,
  type NavReading,
} from "../../src/entry/index.ts";
import { EntryWallet, type EntryOwner } from "../../src/entry/wallet.ts";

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

  readonly rpc = {
    getLatestLedger: () => Promise.resolve({ sequence: this.ledger }),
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

function wallet(
  chain: FakeChain,
  opts: { network?: "testnet" | "mainnet"; nav?: () => Promise<NavReading> } = {},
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
    () => Promise.reject(new Error("no owner signature in these tests")),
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
    expect(r).toEqual({ sold: false, offer: { bonds: 2n * UNIT, atLeast: (UNIT * 995n) / 1000n } });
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
