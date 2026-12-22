/**
 * The owner app's camp deploy signs its proofs of possession once: a
 * footprint miss (another camp created between simulation and inclusion) is
 * retried with the same signed bytes, and a second attempt in the same
 * session after a failure sends those bytes again instead of signing LMS
 * leaf 0 a second time. Real ML-DSA-65 and LMS keys; the chain call and the
 * device store are doubles.
 */
import {
  LmsKey,
  TransactionFailedError,
  campAddress,
  mlDsaFromSeed,
  mlDsaKeyHash,
  mlDsaSigData,
  popMessage,
  signatureLeaf,
  toHex,
  type SorobanResult,
} from "@bondfire/core";
import {
  Account,
  Address,
  Keypair,
  MuxedAccount,
  Networks,
  StrKey,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.fn<() => Promise<{ nav7: bigint; timestamp: number }>>();
vi.mock("@bondfire/core", async (original) => ({
  ...(await original<typeof import("@bondfire/core")>()),
  readMainnetNav: () => nav(),
}));
vi.mock("../src/store/secure.ts", () => ({
  entryStore: () => ({}),
  setCampAddress: () => Promise.resolve(),
}));

const { CampChain, campConfig } = await import("../src/chain/camp.ts");
const { PoolOffTarget, PoolPriceUnknown } = await import("../src/ui/practice.ts");
const { usd, usdSpent } = await import("../src/ui/common.tsx");
const { DEPLOYMENT } = await import("../src/env.ts");

const CAMP = StrKey.encodeContract(Buffer.alloc(32, 3));
const mldsa = mlDsaFromSeed(new Uint8Array(32).fill(5));
const lms = LmsKey.fromSeed(new Uint8Array(16).fill(6), new Uint8Array(32).fill(7));
const owner = {
  mldsaPublicKey: mldsa.publicKey,
  mldsaKeyHash: mlDsaKeyHash(mldsa.publicKey),
  lmsPublicKey: lms.publicKey(),
  entry: Keypair.random().publicKey(),
  salt: new Uint8Array(32).fill(8),
};

/**
 * A camp chain whose key worker counts the proofs it signs and whose
 * factory `deploy` fails with the next entry of `failures`, then deploys
 * the camp.
 */
function setup(failures: Error[]) {
  const pops: Uint8Array[] = [];
  const worker = {
    pop: (message: Uint8Array) => {
      pops.push(message);
      return Promise.resolve({ mldsa: mlDsaSigData(mldsa, message), lms: lms.sign(0, message) });
    },
  };
  // Only `pop` is reached by deploy; the rest of the worker is never called here.
  const chain = new CampChain(worker as never, owner);
  const sent: string[][] = [];
  vi.spyOn(chain.chain, "invokeWith").mockImplementation(
    (_signer, contract: string, method: string, args: xdr.ScVal[]) => {
      if (contract !== campConfig.factory || method !== "deploy") {
        throw new Error(`unexpected ${method}`);
      }
      sent.push(args.map((a) => toHex(scValToNative(a) as Uint8Array)));
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve<SorobanResult>({
        hash: "deploy",
        ledger: 1,
        returnValue: new Address(CAMP).toScVal(),
      });
    },
  );
  return { chain, pops, sent };
}

const miss = (n: number) => new TransactionFailedError(String(n).repeat(64), true);

describe("CampChain.deploy", () => {
  it("sends both proofs over the camp's pop message to the deployment's factory", async () => {
    const { chain, pops, sent } = setup([]);
    expect(campConfig.factory).toBe(DEPLOYMENT.contracts.factory);
    const r = await chain.deploy(CAMP);
    expect(r.hash).toBe("deploy");
    expect(pops).toHaveLength(1);
    const message = popMessage(Networks.TESTNET, CAMP, owner.mldsaKeyHash, owner.lmsPublicKey);
    expect(toHex(pops[0] ?? new Uint8Array())).toBe(toHex(message));
    const [keyHash, lmsKey, , lmsPop, salt] = (sent[0] ?? []).map((h) => Buffer.from(h, "hex"));
    if (!keyHash || !lmsKey || !lmsPop || !salt) throw new Error("missing args");
    expect(toHex(keyHash)).toBe(toHex(owner.mldsaKeyHash));
    expect(signatureLeaf(lmsPop)).toBe(0);
    expect(toHex(lmsKey)).toBe(toHex(owner.lmsPublicKey));
    expect(toHex(salt)).toBe(toHex(owner.salt));
  });

  it("retries a footprint miss with the same signed bytes; leaf 0 signs once", async () => {
    const { chain, pops, sent } = setup([miss(1), miss(2)]);
    await chain.deploy(CAMP);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toEqual(sent[0]);
    expect(pops).toHaveLength(1);
  });

  it("sends the same bytes again on a second attempt after a failure, signing nothing", async () => {
    const { chain, pops, sent } = setup([new Error("send failed (ERROR)")]);
    await expect(chain.deploy(CAMP)).rejects.toThrow("send failed");
    await chain.deploy(CAMP);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(pops).toHaveLength(1);
  });
});

describe("the camp's address and the pass's ceiling", () => {
  it("is computed from the keys; another address from the server is an error, not a camp", async () => {
    const { chain } = setup([]);
    const own = campAddress(Networks.TESTNET, campConfig.factory, owner);
    const read = vi.spyOn(chain.chain, "read").mockResolvedValue(own);
    expect(await chain.campAddress()).toBe(own);
    read.mockResolvedValue(CAMP);
    await expect(chain.campAddress()).rejects.toThrow("wrong camp address");
  });

  it("shows on the practice site the cap that signing will take, from the target", async () => {
    const { chain } = setup([]);
    // The pool is in a dip; its target is the NAV.
    vi.spyOn(chain.chain, "read").mockResolvedValue([10_737_900n, 10_000_000n]);
    const now = Math.floor(Date.now() / 1000);
    nav.mockResolvedValue({ nav7: 11_070_000n, timestamp: now });
    expect(await chain.defaultCeiling()).toEqual({ ceiling: 11_402_100n, warn: null });
    // Without a NAV, from the pool's price; the hold then compares the two.
    nav.mockRejectedValue(new Error("down"));
    expect(await chain.defaultCeiling()).toEqual({ ceiling: 11_060_037n, warn: null });
  });

  describe("signed on the practice site", () => {
    const TARGET = 11_070_000n;
    /** The pool 3% under its target: what its price would give if it were asked. */
    const inADip = () => {
      const { chain } = setup([]);
      vi.spyOn(chain.chain, "read").mockResolvedValue([10_737_900n, 10_000_000n]);
      return chain;
    };
    const reply = (body: unknown, status = 200) =>
      vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(JSON.stringify(body), { status }));
    const prices = (priceAfter: bigint) => ({
      priceBefore: "10737900",
      priceAfter: String(priceAfter),
      target: String(TARGET),
      hash: null,
    });
    afterEach(() => vi.restoreAllMocks());

    it("is 3% over the target the pool was moved back to, never over the pool's own price", async () => {
      const chain = inADip();
      const sent = reply(prices(TARGET - 20_000n));
      expect(await chain.signingCeiling()).toEqual({ ceiling: 11_402_100n, warn: null });
      expect(sent.mock.calls[0]?.[0]).toBe("/api/practice/rebalance");
    });

    it("signs nothing when the pool is not at its target, or the service does not say", async () => {
      const chain = inADip();
      const refused = (why: typeof PoolOffTarget | typeof PoolPriceUnknown = PoolOffTarget) =>
        expect(chain.signingCeiling()).rejects.toThrow(why);
      // Still in the dip (3% under), and just past half a percent on either side.
      for (const p of [10_737_900n, TARGET - 55_351n, TARGET + 55_351n]) {
        reply(prices(p));
        await refused();
      }
      reply(prices(TARGET + 55_350n));
      expect((await chain.signingCeiling()).ceiling).toBe(11_402_100n);
      for (const [body, status] of [
        [{ error: "busy" }, 503],
        [{ error: "rate_limited" }, 429],
        [prices(TARGET), 500],
        [{ target: String(TARGET) }, 200],
        [{ target: "0", priceAfter: "0" }, 200],
        [{ target: 1.107, priceAfter: 1.107 }, 200],
        [null, 200],
      ] as const) {
        reply(body, status);
        await refused(PoolPriceUnknown);
      }
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("late", "TimeoutError"));
      await refused(PoolPriceUnknown);
    });
  });
});

describe("what keeper buys spent", () => {
  it("shows a dip buy of 10 USDC, one base unit short, as $10.00", () => {
    expect(usd(99_999_999n)).toBe("9.99");
    expect(usdSpent(99_999_999n)).toBe("10.00");
    expect(usdSpent(100_000_000n)).toBe("10.00");
    // Three buys, two of them on a dip.
    expect(usdSpent(299_999_998n)).toBe("30.00");
    expect(usdSpent(45_600_000n)).toBe("4.56");
    expect(usdSpent(0n)).toBe("0.00");
  });
});

describe("the exchange address check", () => {
  it("refuses the entry wallet itself, and its muxed form, before reading anything", async () => {
    const { chain } = setup([]);
    vi.spyOn(chain.wallet, "checkExchangeSend").mockResolvedValue({ type: "none" });
    const load = vi.spyOn(chain.chain.horizon, "loadAccount");
    await expect(chain.checkExchangeSend(owner.entry, "1", false)).rejects.toThrow(
      "This is your own entry wallet. Nothing was signed or sent.",
    );
    const muxed = new MuxedAccount(new Account(owner.entry, "0"), "7").accountId();
    await expect(chain.checkExchangeSend(muxed, "", false)).rejects.toThrow(/own entry wallet/);
    expect(load).not.toHaveBeenCalled();
  });
});
