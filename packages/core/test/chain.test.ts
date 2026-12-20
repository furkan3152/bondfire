import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { assembleCampCall } from "../src/camp.ts";
import {
  Chain,
  INSTRUCTION_MARGIN,
  MARGIN_FEE_PER_10K_INSTRUCTIONS,
  RpcRefusedError,
  assembleWithMargin,
  retryRpc,
} from "../src/chain.ts";

const local = {
  name: "testnet" as const,
  passphrase: Networks.STANDALONE,
  rpcUrl: "http://localhost:8000/rpc",
  horizonUrl: "http://localhost:8000",
  friendbotUrl: "http://localhost:8000/friendbot",
};

describe("Chain options", () => {
  it("refuses plain-HTTP servers unless allowHttp is set", () => {
    expect(() => new Chain(local)).toThrow();
    const chain = new Chain(local, { allowHttp: true });
    expect(chain.network).toBe(local);
  });
});

/** The Soroban resources an assembled transaction declares. */
function sorobanData(tx: Transaction) {
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.value.tx.ext.type !== "sorobanData") {
    throw new Error("not a Soroban transaction");
  }
  return envelope.value.tx.ext.value;
}

describe("assembleWithMargin", () => {
  // The resources of testnet transaction 01e46cc5...b4ff, a pool swap that
  // declared 3,542,039 instructions as simulated and ran out of them.
  const simulated = { instructions: 3_542_039, read: 116, write: 2_536, fee: 19_944n };
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: StrKey.encodeContract(Buffer.alloc(32, 7)),
        function: "swap",
        args: [],
      }),
    )
    .setTimeout(30)
    .build();
  const sim = (): rpc.Api.SimulateTransactionSuccessResponse => ({
    _parsed: true,
    id: "1",
    latestLedger: 1,
    events: [],
    minResourceFee: simulated.fee.toString(),
    transactionData: new SorobanDataBuilder()
      .setResources(simulated.instructions, simulated.read, simulated.write)
      .setResourceFee(simulated.fee),
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  });

  it("declares more instructions than simulated and pays for them", () => {
    const assembled = assembleWithMargin(tx, sim());
    const data = sorobanData(assembled);
    const declared = data.resources.instructions;
    const extra =
      Math.ceil((simulated.instructions * INSTRUCTION_MARGIN.percent) / 100) +
      INSTRUCTION_MARGIN.fixed;
    expect(declared).toBe(simulated.instructions + extra);
    // The same swap applied normally uses 4,345,435 instructions; the short
    // simulation of 3,542,039 failed it.
    expect(declared).toBeGreaterThanOrEqual(4_345_435);
    expect(data.resources.diskReadBytes).toBe(simulated.read);
    expect(data.resources.writeBytes).toBe(simulated.write);
    // The resource fee grows by the instruction fee of the margin only.
    const fee = data.resourceFee;
    expect(fee).toBe(
      simulated.fee + (BigInt(extra) * MARGIN_FEE_PER_10K_INSTRUCTIONS + 9_999n) / 10_000n,
    );
    expect(fee - simulated.fee).toBeLessThan(10_000n);
    // The envelope fee is the inclusion fee plus the raised resource fee.
    expect(BigInt(assembled.fee)).toBe(100n + fee);
  });

  it("covers the short keeper-buy simulations measured on testnet", () => {
    // Simulated at 11,388,085, applied at about 11.72 million.
    const s = sim();
    s.transactionData.setResources(11_388_085, simulated.read, simulated.write);
    expect(sorobanData(assembleWithMargin(tx, s)).resources.instructions).toBeGreaterThan(
      11_726_925,
    );
  });

  it("does not change the simulation it was given", () => {
    const s = sim();
    assembleWithMargin(tx, s);
    expect(s.transactionData.build().resources.instructions).toBe(simulated.instructions);
    expect(s.minResourceFee).toBe(simulated.fee.toString());
  });
});

describe("call sites declare the margin", () => {
  // The simulation every stubbed call returns: a short one, as measured.
  const simulated = 3_542_039;
  const declared =
    simulated +
    Math.ceil((simulated * INSTRUCTION_MARGIN.percent) / 100) +
    INSTRUCTION_MARGIN.fixed;

  /** A Chain whose RPC answers from stubs and records what it was sent. */
  function stubbedChain() {
    const chain = new Chain(local, { allowHttp: true });
    const sent: Transaction[] = [];
    const source = Keypair.random();
    Object.assign(chain.rpc, {
      getAccount: (id: string) => Promise.resolve(new Account(id, "5")),
      simulateTransaction: (): Promise<rpc.Api.SimulateTransactionSuccessResponse> =>
        Promise.resolve({
          _parsed: true,
          id: "1",
          latestLedger: 1,
          events: [],
          minResourceFee: "19944",
          transactionData: new SorobanDataBuilder()
            .setResources(simulated, 116, 2_536)
            .setResourceFee(19_944n),
          result: { auth: [], retval: xdr.ScVal.scvVoid() },
        }),
      sendTransaction: (tx: Transaction) => {
        sent.push(tx);
        return Promise.resolve({ status: "PENDING", hash: "ab".repeat(32) });
      },
      pollTransaction: () =>
        Promise.resolve({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 2 }),
    });
    return { chain, sent, source };
  }
  const contract = StrKey.encodeContract(Buffer.alloc(32, 7));

  it("Chain.invoke", async () => {
    const { chain, sent, source } = stubbedChain();
    await chain.invoke(source, contract, "swap", []);
    expect(sent.map((tx) => sorobanData(tx).resources.instructions)).toEqual([declared]);
  });

  it("Chain.invokeWith", async () => {
    const { chain, sent, source } = stubbedChain();
    await chain.invokeWith(
      {
        publicKey: () => source.publicKey(),
        signTransaction: (tx) => Promise.resolve(tx),
      },
      contract,
      "swap",
      [],
    );
    expect(sent.map((tx) => sorobanData(tx).resources.instructions)).toEqual([declared]);
  });

  it("assembleCampCall", async () => {
    const { chain, source } = stubbedChain();
    const tx = await assembleCampCall(
      chain,
      source.publicKey(),
      { contract, method: "swap", args: [] },
      [],
    );
    expect(sorobanData(tx).resources.instructions).toBe(declared);
  });
});

describe("Chain.friendbot", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns only once the RPC server sees the funded account", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 200 })));
    const chain = new Chain(local, { allowHttp: true });
    let lookups = 0;
    Object.assign(chain.rpc, {
      // The RPC server lags friendbot: the first two lookups miss.
      getAccount: (id: string) =>
        ++lookups <= 2
          ? Promise.reject(new Error(`Account not found: ${id}`))
          : Promise.resolve(new Account(id, "5")),
    });
    const account = Keypair.random().publicKey();
    await chain.friendbot(account);
    expect(lookups).toBe(3);
    // A server that never sees it is an error, not a silent return.
    lookups = -1_000;
    await expect(chain.waitForAccount(account, 3, 1)).rejects.toThrow("does not see");
  });
});

describe("refused RPC requests (the public testnet RPC refuses bursts)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const TOO_HEAVY = { code: -32001, message: "request too heavy" };
  /** An RPC server that refuses the first `refusals` requests, then answers `result`. */
  function rpcServer(refusals: number, result: unknown) {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      methods.push((JSON.parse(init.body) as { method: string }).method);
      const body =
        methods.length <= refusals
          ? { jsonrpc: "2.0", id: 1, error: TOO_HEAVY }
          : { jsonrpc: "2.0", id: 1, result };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    return methods;
  }
  const bumpTx = () =>
    new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
      fee: "100",
      networkPassphrase: local.passphrase,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
      .setTimeout(30)
      .build();
  /** Runs `request` with the retry waits skipped. */
  async function withoutWaits<T>(request: Promise<T>): Promise<T> {
    const settled = request.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.runAllTimersAsync();
    const out = await settled;
    if ("error" in out) throw out.error;
    return out.value;
  }

  it("a read the server refuses is tried again until it answers", async () => {
    vi.useFakeTimers();
    const methods = rpcServer(2, { status: "healthy", latestLedger: 42 });
    const chain = new Chain(local, { allowHttp: true });
    const health = await withoutWaits(chain.rpc.getHealth());
    expect(health.latestLedger).toBe(42);
    expect(methods).toEqual(["getHealth", "getHealth", "getHealth"]);
  });

  it("so are the reads that call the server directly, such as getNetwork", async () => {
    vi.useFakeTimers();
    const methods = rpcServer(1, { passphrase: local.passphrase, protocolVersion: 23 });
    const chain = new Chain(local, { allowHttp: true });
    const network = await withoutWaits(chain.rpc.getNetwork());
    expect(network.passphrase).toBe(local.passphrase);
    expect(methods).toEqual(["getNetwork", "getNetwork"]);
  });

  it("so is a simulation; the contract's own answer comes back as it is", async () => {
    vi.useFakeTimers();
    const methods = rpcServer(1, { latestLedger: 7, error: "HostError: Error(Contract, #3002)" });
    const chain = new Chain(local, { allowHttp: true });
    const sim = await withoutWaits(chain.rpc.simulateTransaction(bumpTx()));
    expect(rpc.Api.isSimulationError(sim) && sim.error).toBe("HostError: Error(Contract, #3002)");
    expect(methods).toEqual(["simulateTransaction", "simulateTransaction"]);
  });

  it("the last refusal is an Error that says what the server answered", async () => {
    vi.useFakeTimers();
    const methods = rpcServer(Infinity, null);
    const chain = new Chain(local, { allowHttp: true });
    const error = await withoutWaits(chain.rpc.getHealth()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcRefusedError);
    expect((error as Error).message).toBe(
      `the Stellar RPC server refused getHealth: ${JSON.stringify(TOO_HEAVY)}`,
    );
    expect(methods).toHaveLength(4);
  });

  it("a send is never tried again; its refusal still reads in words", async () => {
    const methods = rpcServer(Infinity, null);
    const chain = new Chain(local, { allowHttp: true });
    await expect(chain.rpc.sendTransaction(bumpTx())).rejects.toThrow(
      "the Stellar RPC server refused sendTransaction",
    );
    expect(methods).toEqual(["sendTransaction"]);
  });

  it("an Error that is not a refusal is thrown at once; HTTP 503 is a refusal", async () => {
    let calls = 0;
    const notFound = new Error("Account not found");
    await expect(
      retryRpc(
        "getAccount",
        () => {
          calls++;
          return Promise.reject(notFound);
        },
        4,
        0,
      ),
    ).rejects.toBe(notFound);
    expect(calls).toBe(1);

    calls = 0;
    const busy = Object.assign(new Error("Request failed with status code 503"), {
      response: { status: 503 },
    });
    const answer = await retryRpc(
      "getHealth",
      () => (++calls < 3 ? Promise.reject(busy) : Promise.resolve("ok")),
      4,
      0,
    );
    expect(answer).toBe("ok");
    expect(calls).toBe(3);
  });
});
