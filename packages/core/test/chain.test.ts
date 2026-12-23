import { readFileSync } from "node:fs";

import {
  Account,
  Contract,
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
  CLASSIC_FEE,
  Chain,
  DEVICE_AHEAD_MAX_SECONDS,
  INSTRUCTION_MARGIN,
  MARGIN_FEE_PER_10K_INSTRUCTIONS,
  RpcRefusedError,
  SETTLE_SIMULATIONS,
  TX_VALID_SECONDS,
  assembleWithMargin,
  footprintInstances,
  retryRpc,
  sorobanInclusionFee,
} from "../src/chain.ts";
import { TransactionFailedError, TransactionTimeError } from "../src/entry/failure.ts";

const local = {
  name: "testnet" as const,
  passphrase: Networks.STANDALONE,
  rpcUrl: "http://localhost:8000/rpc",
  horizonUrl: "http://localhost:8000",
  friendbotUrl: "http://localhost:8000/friendbot",
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
      getLatestLedger: () => Promise.reject(new Error("offline")),
      getFeeStats: () => Promise.reject(new Error("offline")),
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
    expect(chain.newestLedger).toBe(7);
  });

  it("the newest ledger an account read or a simulation came from is kept", async () => {
    const chain = new Chain(local, { allowHttp: true });
    const from = async (latestLedger: number) => {
      rpcServer(0, { latestLedger, entries: [] });
      // No such account here: the answer still names its ledger.
      await expect(chain.rpc.getAccount(Keypair.random().publicKey())).rejects.toThrow();
      return chain.newestLedger;
    };
    expect(await from(9)).toBe(9);
    expect(await from(8)).toBe(9);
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

  /** A server whose first `drops` connections fail before any answer. */
  function droppingServer(drops: number, result: unknown) {
    const methods = rpcServer(0, result);
    const answer = fetch;
    let calls = 0;
    vi.stubGlobal("fetch", (url: string, init: { body: string }) => {
      if (++calls > drops) return answer(url, init);
      methods.push("dropped");
      return Promise.reject(new TypeError("fetch failed"));
    });
    return methods;
  }

  it("a read or a simulation whose connection failed is tried again", async () => {
    vi.useFakeTimers();
    const chain = new Chain(local, { allowHttp: true });
    const reads = droppingServer(2, { status: "healthy", latestLedger: 42 });
    expect((await withoutWaits(chain.rpc.getHealth())).latestLedger).toBe(42);
    expect(reads).toEqual(["dropped", "dropped", "getHealth"]);
    const sims = droppingServer(1, { latestLedger: 7, error: "HostError" });
    await withoutWaits(chain.rpc.simulateTransaction(bumpTx()));
    expect(sims).toEqual(["dropped", "simulateTransaction"]);
  });

  it("a server that stays out of reach is still told from one that refuses", async () => {
    vi.useFakeTimers();
    const methods = droppingServer(Infinity, null);
    const chain = new Chain(local, { allowHttp: true });
    const error = await withoutWaits(chain.rpc.getHealth()).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(RpcRefusedError);
    expect((error as Error).message).toBe("fetch failed");
    expect(methods).toHaveLength(4);
  });

  it("a send whose connection failed is not tried again: it may have landed", async () => {
    const methods = droppingServer(1, null);
    const chain = new Chain(local, { allowHttp: true });
    await expect(chain.rpc.sendTransaction(bumpTx())).rejects.toThrow("fetch failed");
    expect(methods).toEqual(["dropped"]);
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

/** A small classic transaction, valid for 30 s. */
const anyTx = () =>
  new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
    fee: "100",
    networkPassphrase: local.passphrase,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(30)
    .build();

describe("fees follow the network", () => {
  it("offers the Soroban p90, at least 100 and at most 10,000 stroops", () => {
    expect(sorobanInclusionFee("200")).toBe(200);
    expect(sorobanInclusionFee("50")).toBe(100);
    expect(sorobanInclusionFee("250000")).toBe(10_000);
    expect(sorobanInclusionFee(null)).toBe(100);
    expect(sorobanInclusionFee("not a number")).toBe(100);
    expect(CLASSIC_FEE).toBe(1_000);
  });

  it("builds Soroban transactions with the p90 and classic ones with the fixed fee", async () => {
    const chain = new Chain(local, { allowHttp: true });
    Object.assign(chain.rpc, {
      getFeeStats: () => Promise.resolve({ sorobanInclusionFee: { p90: "200" } }),
    });
    const account = new Account(Keypair.random().publicKey(), "1");
    const op = Operation.bumpSequence({ bumpTo: "2" });
    expect((await chain.builder(account)).addOperation(op).build().fee).toBe("200");
    expect((await chain.builder(account, "classic")).addOperation(op).build().fee).toBe("1000");
  });
});

describe("time bounds from the network, not the device clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the time from the latest ledger's close time", async () => {
    const network = Date.UTC(2026, 11, 21, 6, 0, 0);
    // The device clock is a day behind.
    vi.useFakeTimers({ now: network - 86_400_000 });
    const chain = new Chain(local, { allowHttp: true });
    Object.assign(chain.horizon, {
      ledgers: () => {
        const q = {
          order: () => q,
          limit: () => q,
          call: () =>
            Promise.resolve({ records: [{ closed_at: new Date(network).toISOString() }] }),
        };
        return q;
      },
    });
    Object.assign(chain.rpc, { getLatestLedger: () => Promise.reject(new Error("offline")) });
    expect(await chain.networkNow()).toBe(network / 1000);
    expect(await chain.timeBounds()).toEqual({
      minTime: 0,
      maxTime: network / 1000 + TX_VALID_SECONDS,
    });
  });

  /** Horizon's latest ledger closed at `closedMs` with `sequence`; the RPC server is at `rpcSequence`. */
  const network = (closedMs: number, sequence: number, rpcSequence = sequence) => {
    const chain = new Chain(local, { allowHttp: true });
    Object.assign(chain.horizon, {
      ledgers: () => {
        const q = {
          order: () => q,
          limit: () => q,
          call: () =>
            Promise.resolve({
              records: [{ closed_at: new Date(closedMs).toISOString(), sequence }],
            }),
        };
        return q;
      },
    });
    Object.assign(chain.rpc, {
      getLatestLedger: () => Promise.resolve({ sequence: rpcSequence }),
    });
    return chain;
  };

  it("adds the ledgers Horizon is behind the RPC server, so a lagging Horizon does not hold the time back", async () => {
    const real = Date.UTC(2026, 11, 21, 6, 0, 0);
    vi.useFakeTimers({ now: real });
    // Horizon's latest ledger is 30 ledgers (150 s) old.
    const chain = network(real - 150_000, 1000, 1030);
    expect(await chain.networkNow()).toBe(real / 1000);
  });

  it("signs for the RPC server's ledger only when Horizon's allows for it", async () => {
    const real = Date.UTC(2026, 11, 21, 6, 0, 0);
    vi.useFakeTimers({ now: real });
    expect(await network(real - 5_000, 1000, 1002).signingLedger()).toBe(1002);
    // Horizon lags by 10 minutes: its ledger's age allows for the 120 ledgers since.
    expect(await network(real - 600_000, 1000, 1120).signingLedger()).toBe(1120);
    for (const [age, named] of [
      [5_000, 1_100],
      [5_000, 3_001_000],
      // However old Horizon's ledger, or fast this clock, an hour is the most.
      [365 * 86_400_000, 3_001_000],
      [NaN, 1000],
    ] as const) {
      const chain = network(real, 1000, named);
      const closed_at = Number.isNaN(age) ? "" : new Date(real - age).toISOString();
      const q = {
        order: () => q,
        limit: () => q,
        call: () => ({ records: [{ sequence: 1000, closed_at }] }),
      };
      Object.assign(chain.horizon, { ledgers: () => q });
      await expect(chain.signingLedger()).rejects.toThrow("Nothing was signed.");
    }
  });

  it("uses the later of the device clock and the network time, the device at most 10 minutes ahead", async () => {
    const real = Date.UTC(2026, 11, 21, 6, 0, 0);
    vi.useFakeTimers({ now: real });
    // Horizon lags by 600 s and the RPC server cannot say by how much: the
    // right device clock still gives a bound that has not passed.
    const lagging = network(real - 600_000, 1000);
    expect((await lagging.timeBounds()).maxTime).toBe(real / 1000 + TX_VALID_SECONDS);
    // A device clock a day ahead extends the bound by 10 minutes at most.
    vi.setSystemTime(real + 86_400_000);
    const ahead = network(real, 1000);
    expect((await ahead.timeBounds()).maxTime).toBe(
      real / 1000 + DEVICE_AHEAD_MAX_SECONDS + TX_VALID_SECONDS,
    );
    expect(DEVICE_AHEAD_MAX_SECONDS).toBe(600);
  });

  it("a time refusal names the clock only when it is off, and the network time is read again", async () => {
    const real = Date.UTC(2026, 11, 21, 6, 0, 0);
    vi.useFakeTimers({ now: real });
    const right = network(real, 1000);
    await right.networkNow();
    const plain = right.timeRefusal("late", "ab");
    expect(plain.clockOff).toBe(false);
    expect(plain.message).not.toMatch(/clock/);
    let reads = 0;
    const off = network(real - 3_600_000, 1000);
    const horizonLedgers = off.horizon.ledgers.bind(off.horizon);
    Object.assign(off.horizon, {
      ledgers: () => {
        reads++;
        return horizonLedgers();
      },
    });
    await off.networkNow();
    const named = off.timeRefusal("early");
    expect(named).toBeInstanceOf(TransactionTimeError);
    expect(named.clockOff).toBe(true);
    expect(named.message).toMatch(/clock/);
    await off.networkNow();
    expect(reads).toBe(2);
  });

  it("falls back to the device clock when Horizon cannot be read", async () => {
    const chain = new Chain(local, { allowHttp: true });
    Object.assign(chain.horizon, {
      ledgers: () => {
        throw new Error("offline");
      },
    });
    const now = Math.floor(Date.now() / 1000);
    expect(Math.abs((await chain.networkNow()) - now)).toBeLessThanOrEqual(1);
  });

  it("turns tx_too_late and tx_too_early into a TransactionTimeError", async () => {
    for (const [code, kind] of [
      ["txTooLate", "late"],
      ["txTooEarly", "early"],
    ] as const) {
      const chain = new Chain(local, { allowHttp: true });
      Object.assign(chain.rpc, {
        sendTransaction: () =>
          Promise.resolve({
            status: "ERROR",
            hash: "cd".repeat(32),
            errorResult: { result: { type: code } },
          }),
      });
      const failure = await chain.send(anyTx()).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(TransactionTimeError);
      expect((failure as TransactionTimeError).kind).toBe(kind);
    }
  });

  it("a failed transaction carries its contract error codes (the pool's 2006 on testnet)", async () => {
    const recorded = JSON.parse(
      readFileSync(new URL("./fixtures/pool-swap-2006-failed.json", import.meta.url), "utf8"),
    ) as { hash: string; diagnosticEventsXdr: string[] };
    const chain = new Chain(local, { allowHttp: true });
    Object.assign(chain.rpc, {
      sendTransaction: () => Promise.resolve({ status: "PENDING", hash: recorded.hash }),
      pollTransaction: () =>
        Promise.resolve({
          status: rpc.Api.GetTransactionStatus.FAILED,
          diagnosticEventsXdr: recorded.diagnosticEventsXdr.map((e) =>
            xdr.DiagnosticEvent.fromXdr(e, "base64"),
          ),
        }),
    });
    const failure = await chain.send(anyTx()).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransactionFailedError);
    expect((failure as TransactionFailedError).contractCodes).toEqual([2006]);
    expect((failure as TransactionFailedError).footprintMiss).toBe(false);
    expect((failure as TransactionFailedError).message).toBe(
      `transaction ${recorded.hash} ended FAILED`,
    );
  });

  it("does not reuse a sequence number when a server that is behind still answers with it", async () => {
    vi.useFakeTimers();
    const chain = new Chain(local, { allowHttp: true });
    let onServer = "7";
    vi.spyOn(rpc.Server.prototype, "getAccount").mockImplementation((id) =>
      Promise.resolve(new Account(id, onServer)),
    );
    const { FAILED, SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;
    let status = NOT_FOUND;
    Object.assign(chain.rpc, {
      sendTransaction: () => Promise.resolve({ status: "PENDING", hash: "ef".repeat(32) }),
      pollTransaction: () => Promise.resolve({ status, ledger: 2 }),
    });
    const id = Keypair.random().publicKey();
    const number = async () => (await chain.rpc.getAccount(id)).sequenceNumber();
    const send = async (ends: typeof status) => {
      status = ends;
      const tx = new TransactionBuilder(await chain.rpc.getAccount(id), {
        fee: "100",
        networkPassphrase: local.passphrase,
      })
        .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
        .setTimeout(30)
        .build();
      await chain.send(tx).catch(() => undefined);
    };

    await send(NOT_FOUND); // Never reached the ledger: 8 is still free.
    expect(await number()).toBe("7");
    await send(FAILED); // Reached the ledger and failed: 8 is used.
    expect(await number()).toBe("8");
    await send(SUCCESS);
    expect(await number()).toBe("9");
    onServer = "12"; // Used elsewhere meanwhile: the server's number counts.
    expect(await number()).toBe("12");
    onServer = "3"; // After a minute the server is believed again (a testnet reset).
    vi.advanceTimersByTime(61_000);
    expect(await number()).toBe("3");
  });

  it("waits for a result for as long as the time bound lasts", async () => {
    const chain = new Chain(local, { allowHttp: true });
    let attempts = 0;
    Object.assign(chain.rpc, {
      sendTransaction: () => Promise.resolve({ status: "PENDING", hash: "ef".repeat(32) }),
      pollTransaction: (_h: string, o: { attempts: number }) => {
        attempts = o.attempts;
        return Promise.resolve({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 2 });
      },
    });
    Object.assign(chain.horizon, {
      ledgers: () => {
        throw new Error("offline");
      },
    });
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
      timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 300 },
    })
      .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
      .build();
    await chain.send(tx);
    // 300 s of validity left, plus 20 one-second polls.
    expect(attempts).toBeGreaterThanOrEqual(319);
    expect(attempts).toBeLessThanOrEqual(321);
  });
});

describe("a read that must not be older than an earlier one", () => {
  const contract = StrKey.encodeContract(Buffer.alloc(32, 9));
  /** A server whose simulations answer from `ledgers`, one after the other. */
  function laggingChain(ledgers: number[]) {
    vi.stubGlobal("setTimeout", (f: () => void) => {
      queueMicrotask(f);
      return 0;
    });
    const chain = new Chain(local, { allowHttp: true });
    let i = 0;
    Object.assign(chain.rpc, {
      getAccount: (a: string) => Promise.resolve(new Account(a, "0")),
      simulateTransaction: () => {
        const ledger = ledgers[Math.min(i++, ledgers.length - 1)] ?? 0;
        const retval = xdr.ScVal.scvU32(ledger);
        return Promise.resolve({ latestLedger: ledger, result: { auth: [], retval } });
      },
    });
    return { chain, asked: () => i };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("is made again until the server has caught up", async () => {
    const { chain } = laggingChain([99, 99, 100]);
    expect(await chain.read(contract, "stats", [], undefined, 100)).toBe(100);
  });

  it("takes any ledger when none is named, and gives up on a server that stays behind", async () => {
    expect(await laggingChain([99]).chain.read(contract, "stats")).toBe(99);
    const { chain, asked } = laggingChain([99]);
    await expect(chain.read(contract, "stats", [], undefined, 100)).rejects.toThrow(
      "behind ledger 100",
    );
    expect(asked()).toBe(15);
  });
});

describe("simulateSettled (footprint miss in the pool's get_reserves)", () => {
  const pool = StrKey.encodeContract(Buffer.alloc(32, 9));

  /** RPC stubs: the pool's instance changed in `changedIn` ledgers; each wait closes one ledger. */
  function settlingChain(changedIn: number[]) {
    const chain = new Chain(local, { allowHttp: true });
    const log: string[] = [];
    let ledger = 100;
    Object.assign(chain.rpc, {
      getLatestLedger: () => Promise.resolve({ sequence: ledger }),
      simulateTransaction: (): Promise<rpc.Api.SimulateTransactionSuccessResponse> => {
        log.push(`simulate@${String(ledger)}`);
        return Promise.resolve({
          _parsed: true,
          id: "1",
          latestLedger: ledger,
          events: [],
          minResourceFee: "100",
          transactionData: new SorobanDataBuilder()
            .setReadOnly([new Contract(pool).getFootprint()])
            .setResourceFee(100),
          result: { auth: [], retval: xdr.ScVal.scvVoid() },
        });
      },
      getLedgerEntries: () =>
        Promise.resolve({
          latestLedger: ledger,
          entries: [{ lastModifiedLedgerSeq: changedIn.includes(ledger) ? ledger : ledger - 7 }],
        }),
    });
    vi.spyOn(chain, "waitForLedger").mockImplementation((n: number) => {
      log.push(`wait ${String(n)}`);
      ledger = n;
      return Promise.resolve();
    });
    return { chain, log };
  }

  it("simulates again in the next ledger when the pool changed in the simulated one", async () => {
    const { chain, log } = settlingChain([100, 101]);
    const sim = await chain.simulateSettled(anyTx());
    expect(sim.latestLedger).toBe(102);
    expect(log).toEqual(["simulate@100", "wait 101", "simulate@101", "wait 102", "simulate@102"]);
  });

  it("uses the first simulation when nothing it reads changed in that ledger", async () => {
    const { chain, log } = settlingChain([]);
    await chain.simulateSettled(anyTx());
    expect(log).toEqual(["simulate@100"]);
  });

  it("gives up waiting after a bounded number of simulations", async () => {
    const { chain, log } = settlingChain([100, 101, 102, 103, 104, 105]);
    await chain.simulateSettled(anyTx());
    expect(log.filter((l) => l.startsWith("simulate"))).toHaveLength(SETTLE_SIMULATIONS);
  });

  it("finds only the contract instances of a footprint", () => {
    const data = new SorobanDataBuilder()
      .setReadOnly([new Contract(pool).getFootprint()])
      .setReadWrite([
        xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 1) })),
      ]);
    expect(footprintInstances(data)).toHaveLength(1);
  });
});
