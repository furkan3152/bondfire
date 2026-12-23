/**
 * The real-money app where it differs from the practice site: a high network
 * fee is asked about before a camp deploy is signed, and the bond's NAV is
 * read through the app's own chain.
 */
import { NETWORKS, type Chain, type SorobanResult } from "@bondfire/core";
import { FeeHighError } from "@bondfire/core/entry";
import { Keypair, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import record from "../../../config/mainnet.json";

const readNav = vi.fn<(chain?: Chain) => Promise<{ nav7: bigint; timestamp: number }>>();
vi.mock("@bondfire/core", async (original) => ({
  ...(await original<typeof import("@bondfire/core")>()),
  readMainnetNav: (chain?: Chain) => readNav(chain),
  // The proofs of possession are tested in deploy.test.ts.
  sendDeploy: (submit: (args: never[]) => Promise<SorobanResult>) => submit([]),
}));
vi.mock("../src/env.ts", async (original) => ({
  ...(await original<typeof import("../src/env.ts")>()),
  NETWORK: "mainnet",
  IS_TESTNET: false,
  PRACTICE: false,
  DEPLOYMENT: record,
}));
vi.mock("../src/store/secure.ts", () => ({
  entryStore: () => ({}),
  setCampAddress: () => Promise.resolve(),
}));
const { CampChain } = await import("../src/chain/camp.ts");

const CAMP = StrKey.encodeContract(Buffer.alloc(32, 3));
const owner = {
  mldsaPublicKey: new Uint8Array(32),
  mldsaKeyHash: new Uint8Array(32),
  lmsPublicKey: new Uint8Array(56),
  entry: Keypair.random().publicKey(),
  salt: new Uint8Array(32),
};

describe("the deploy's network fee", () => {
  /** A deploy whose prepared fee is `fee`; `sent` counts what the entry key was asked to sign. */
  const setup = (fee: bigint, answer: boolean) => {
    const asked: bigint[] = [];
    const worker = { pop: () => Promise.resolve({}) };
    const app = new CampChain(worker as never, owner, (f) => {
      asked.push(f);
      return Promise.resolve(answer);
    });
    const sign = vi
      .spyOn(app.entry, "signTransaction")
      .mockImplementation((tx) => Promise.resolve(tx));
    vi.spyOn(app.wallet, "accountOf").mockRejectedValue(new Error("Horizon is not read here"));
    vi.spyOn(app.chain, "invokeWith").mockImplementation(async (signer) => {
      await signer.signTransaction({ fee: fee.toString() } as unknown as Transaction);
      return { hash: "deploy", ledger: 1, returnValue: null };
    });
    return { app, asked, sign };
  };

  it("is asked about over 2 XLM, and nothing is signed without a yes", async () => {
    const no = setup(540_000_000n, false);
    await expect(no.app.deploy(CAMP)).rejects.toBeInstanceOf(FeeHighError);
    expect(no.asked).toEqual([540_000_000n]);
    expect(no.sign).not.toHaveBeenCalled();
    const yes = setup(540_000_000n, true);
    expect((await yes.app.deploy(CAMP)).hash).toBe("deploy");
  });

  it("is not asked about when it is an ordinary one", async () => {
    const { app, asked } = setup(4_600_000n, false);
    expect((await app.deploy(CAMP)).hash).toBe("deploy");
    expect(asked).toEqual([]);
  });
});

describe("the bond's NAV", () => {
  it("is read through the app's own chain", async () => {
    const app = new CampChain({} as never, owner);
    expect(app.chain.network).toBe(NETWORKS.mainnet);
    vi.spyOn(app.chain, "read").mockResolvedValue([10_850_000n, 10_000_000n]);
    readNav.mockResolvedValue({ nav7: 10_845_000n, timestamp: Math.floor(Date.now() / 1000) });
    await app.defaultCeiling();
    expect(readNav).toHaveBeenCalledWith(app.chain);
  });
});
