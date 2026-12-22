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
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/store/secure.ts", () => ({
  entryStore: () => ({}),
  setCampAddress: () => Promise.resolve(),
}));

const { CampChain, campConfig } = await import("../src/chain/camp.ts");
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

  it("follows the practice pool on the practice site, with no warning", async () => {
    const { chain } = setup([]);
    vi.spyOn(chain.chain, "read").mockResolvedValue([11_000_000n, 10_000_000n]);
    expect(await chain.defaultCeiling()).toEqual({ ceiling: 11_330_000n, warn: null });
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
