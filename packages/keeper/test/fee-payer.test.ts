/** Fee payers for keeper buys (SPEC decision 14, 6.4 "Fee payer"). No live service is called. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  PluginExecutionError,
  PluginTransportError,
  type ChannelsFuncAuthRequest,
} from "@openzeppelin/relayer-plugin-channels";
import {
  TransactionFailedError,
  type Chain,
  type ContractCall,
  type EntrySigner,
  type SorobanResult,
} from "@bondfire/core";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { campConfigOf, modelFor } from "../src/config.ts";
import { DEFAULT_MODEL } from "../src/constants.ts";
import {
  CHANNELS_URL,
  ChannelsFeePayer,
  FallbackFeePayer,
  LocalAccountFeePayer,
  OutcomeUnknownError,
  funcAndAuth,
  selectFeePayer,
  type FeePayer,
} from "../src/fee-payer/index.ts";

import { NotDueError, runKeeper, submitBuy } from "../src/keeper.ts";

import { UNIT } from "../src/constants.ts";
import {
  MAX_PRICE,
  agent,
  answer,
  cfg,
  chainDouble,
  contractId,
  keeperOptions,
  poolOut,
  scriptedModel,
} from "./ledger-double.ts";

const POOL = contractId("pool");
const CAMP = contractId("camp");
const call: ContractCall = { contract: POOL, method: "swap", args: [] };
const signCamp: EntrySigner = (entry) => Promise.resolve(entry);
/** The chain is not touched by these payers. */
const noChain = null as unknown as Chain;
const local = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));

/** The camp's entry as Channels requires it: address credentials, signed by the camp. */
function campEntry(
  credentials: xdr.SorobanCredentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: Address.fromString(CAMP).toScAddress(),
      nonce: xdr.Int64.fromString("7"),
      signatureExpirationLedger: 100,
      signature: xdr.ScVal.scvVoid(),
    }),
  ),
): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(CAMP).toScAddress(),
          functionName: "swap",
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  });
}

function preparedSwap(entry = campEntry()) {
  return new TransactionBuilder(new Account(local.publicKey(), "41"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: POOL,
        function: "swap",
        args: [],
        auth: [entry],
      }),
    )
    .setTimeout(120)
    .build();
}

const pollingChain = (status: rpc.Api.GetTransactionStatus) =>
  ({
    rpc: {
      pollTransaction: (hash: string) => Promise.resolve({ status, ledger: 77, hash }),
    },
  }) as unknown as Chain;

describe("ChannelsFeePayer", () => {
  it("channels_receives_func_and_auth_only", async () => {
    const tx = preparedSwap();
    const sent: ChannelsFuncAuthRequest[] = [];
    let preparedWith = "";
    const payer = new ChannelsFeePayer(
      {
        submitSorobanTransaction: (r) => {
          sent.push(r);
          return Promise.resolve({
            transactionId: "t1",
            hash: "aa".repeat(32),
            status: "confirmed",
          });
        },
      },
      local.publicKey(),
      (_chain, source) => {
        preparedWith = source;
        return Promise.resolve(tx);
      },
    );
    const result = await payer.submit(
      pollingChain(rpc.Api.GetTransactionStatus.SUCCESS),
      call,
      CAMP,
      signCamp,
    );
    expect(preparedWith).toBe(local.publicKey());
    expect(sent).toHaveLength(1);
    const req = sent[0] ?? { func: "", auth: [] };
    expect(Object.keys(req).sort()).toEqual(["auth", "func"]);
    const op = tx.operations[0] as Operation.InvokeHostFunction;
    expect(xdr.HostFunction.fromXdr(req.func, "base64").toXdr("hex")).toBe(op.func.toXdr("hex"));
    expect(req.auth).toEqual([campEntry().toXdr("base64")]);
    expect(result).toEqual({ hash: "aa".repeat(32), ledger: 77, returnValue: null });
  });

  it("trusts the chain, not the service: a failed or missing transaction throws", async () => {
    const submit = (hash: string | null) =>
      new ChannelsFeePayer(
        {
          submitSorobanTransaction: () =>
            Promise.resolve({ transactionId: null, hash, status: null }),
        },
        local.publicKey(),
        () => Promise.resolve(preparedSwap()),
      );
    await expect(
      submit("bb".repeat(32)).submit(
        pollingChain(rpc.Api.GetTransactionStatus.FAILED),
        call,
        CAMP,
        signCamp,
      ),
    ).rejects.toBeInstanceOf(TransactionFailedError);
    await expect(
      submit(null).submit(pollingChain(rpc.Api.GetTransactionStatus.SUCCESS), call, CAMP, signCamp),
    ).rejects.toThrow(/no transaction hash/);
  });

  const failing = (error: Error) =>
    new ChannelsFeePayer(
      { submitSorobanTransaction: () => Promise.reject(error) },
      local.publicKey(),
      () => Promise.resolve(preparedSwap()),
    );
  const ready = pollingChain(rpc.Api.GetTransactionStatus.SUCCESS);

  it("channels_wait_timeout_is_outcome_unknown", async () => {
    const timeout = new PluginExecutionError("Transaction wait timeout. It may still submit.", {
      code: "WAIT_TIMEOUT",
      details: { id: "t9", hash: "dd".repeat(32) },
    });
    const err: unknown = await failing(timeout)
      .submit(ready, call, CAMP, signCamp)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutcomeUnknownError);
    expect((err as OutcomeUnknownError).hash).toBe("dd".repeat(32));
  });

  it("a transport error or an unconfirmed hash is outcome unknown", async () => {
    await expect(
      failing(new PluginTransportError("socket hang up")).submit(ready, call, CAMP, signCamp),
    ).rejects.toBeInstanceOf(OutcomeUnknownError);
    const sent = new ChannelsFeePayer(
      {
        submitSorobanTransaction: () =>
          Promise.resolve({ transactionId: "t2", hash: "ee".repeat(32), status: "pending" }),
      },
      local.publicKey(),
      () => Promise.resolve(preparedSwap()),
    );
    await expect(
      sent.submit(pollingChain(rpc.Api.GetTransactionStatus.NOT_FOUND), call, CAMP, signCamp),
    ).rejects.toBeInstanceOf(OutcomeUnknownError);
  });

  it("a pre-submission refusal is rethrown as the service's error", async () => {
    const refused = new PluginExecutionError("simulation failed", { code: "SIMULATION_FAILED" });
    await expect(failing(refused).submit(ready, call, CAMP, signCamp)).rejects.toBe(refused);
  });

  it("refuses a source-account auth entry, which Channels rejects", () => {
    const tx = preparedSwap(campEntry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount()));
    expect(() => funcAndAuth(tx)).toThrow(/address-credential/);
  });

  it("refuses anything but one contract invocation", () => {
    const two = new TransactionBuilder(new Account(local.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: "5" }))
      .setTimeout(30)
      .build();
    expect(() => funcAndAuth(two)).toThrow(/exactly one contract invocation/);
  });
});

describe("fallback and selection", () => {
  const ok: SorobanResult = { hash: "cc".repeat(32), ledger: 1, returnValue: null };
  const payer = (kind: FeePayer["kind"], run: () => Promise<SorobanResult>) => {
    const p = { kind, used: 0, submit: () => (p.used++, run()) };
    return p;
  };

  it("fallback_selected_when_channels_refuses", async () => {
    const channels = payer("channels", () =>
      Promise.reject(new PluginExecutionError("fee limit", { code: "FEE_LIMIT_EXCEEDED" })),
    );
    const fallback = payer("local", () => Promise.resolve(ok));
    const reasons: string[] = [];
    const both = new FallbackFeePayer(channels, fallback, (r) => reasons.push(r));
    await expect(both.submit(noChain, call, CAMP, signCamp)).resolves.toBe(ok);
    expect(fallback.used).toBe(1);
    expect(reasons).toEqual(["channels_refused"]);
  });

  it("no fallback after WAIT_TIMEOUT, or after any error naming a submission", async () => {
    for (const details of [
      { code: "WAIT_TIMEOUT", details: { id: "t1", hash: null } },
      { code: "SIMULATION_FAILED", details: { hash: "ff".repeat(32) } },
      { code: "KV_ERROR" },
      undefined,
    ]) {
      const channels = payer("channels", () =>
        Promise.reject(new PluginExecutionError("refused?", details)),
      );
      const fallback = payer("local", () => Promise.resolve(ok));
      await expect(
        new FallbackFeePayer(channels, fallback).submit(noChain, call, CAMP, signCamp),
      ).rejects.toThrow();
      expect(fallback.used).toBe(0);
    }
  });

  it("a transport failure is not paid twice: no fallback", async () => {
    const channels = payer("channels", () => Promise.reject(new PluginTransportError("timeout")));
    const fallback = payer("local", () => Promise.resolve(ok));
    await expect(
      new FallbackFeePayer(channels, fallback).submit(noChain, call, CAMP, signCamp),
    ).rejects.toThrow("timeout");
    expect(fallback.used).toBe(0);
  });

  it("demo_uses_local_fee_payer_without_channels_key", () => {
    const l = new LocalAccountFeePayer(local);
    const base = { network: "testnet" as const, local: l, simulationSource: local.publicKey() };
    expect(selectFeePayer({ ...base, channelsApiKey: undefined })).toBe(l);
    expect(selectFeePayer({ ...base, channelsApiKey: "  " })).toBe(l);
    expect(selectFeePayer({ ...base, channelsApiKey: "key" }).kind).toBe("channels_then_local");
    expect(selectFeePayer({ ...base, local: null, channelsApiKey: "key" }).kind).toBe("channels");
    expect(() => selectFeePayer({ ...base, local: null, channelsApiKey: undefined })).toThrow(
      /no fee payer/,
    );
  });

  it("demo_never_requests_a_channels_key", () => {
    expect(CHANNELS_URL).toEqual({
      testnet: "https://channels.openzeppelin.com/testnet",
      mainnet: "https://channels.openzeppelin.com",
    });
    const dir = new URL("../src/fee-payer/", import.meta.url).pathname;
    for (const f of readdirSync(dir)) {
      expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/["'`][^"'`]*\/gen["'`]/);
    }
  });
});

describe("LocalAccountFeePayer", () => {
  const sendingChain = (send: () => Promise<SorobanResult>) => ({ send }) as unknown as Chain;
  const prepare = () => Promise.resolve(preparedSwap());

  it("local_fee_payer_serial_queue_no_sequence_error", async () => {
    let running = 0;
    let most = 0;
    const order: number[] = [];
    let n = 0;
    const send = async () => {
      const id = n++;
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      order.push(id);
      if (id === 0) throw new Error(`send failed (ERROR) for ${"00".repeat(32)}`);
      return { hash: String(id), ledger: id, returnValue: null };
    };
    const payer = new LocalAccountFeePayer(local, prepare);
    const chain = sendingChain(send);
    const runs = [0, 1, 2].map(() => payer.submit(chain, call, CAMP, signCamp));
    const settled = await Promise.allSettled(runs);
    expect(most).toBe(1);
    expect(order).toEqual([0, 1, 2]);
    expect(settled.map((s) => s.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  });

  it("a send that RPC rejected or that failed on chain keeps its error; anything else is unknown", async () => {
    const payer = new LocalAccountFeePayer(local, prepare);
    const failWith = (message: string) =>
      payer.submit(
        sendingChain(() => Promise.reject(new Error(message))),
        call,
        CAMP,
        signCamp,
      );
    await expect(failWith(`send failed (TRY_AGAIN_LATER) for ${"01".repeat(32)}`)).rejects.toThrow(
      /^send failed/,
    );
    await expect(failWith(`transaction ${"02".repeat(32)} ended FAILED`)).rejects.toThrow(
      /ended FAILED$/,
    );
    await expect(failWith(`transaction ${"03".repeat(32)} ended NOT_FOUND`)).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    );
    await expect(failWith("fetch failed")).rejects.toBeInstanceOf(OutcomeUnknownError);
  });
});

describe("a check that fails before the transaction is sent", () => {
  const stop = new Error("already made");
  const beforeSend = () => Promise.reject(stop);

  it("stops both payers with its own error, and the fallback is not asked", async () => {
    let sent = 0;
    const chain = { send: () => Promise.resolve(sent++) } as unknown as Chain;
    const prepare = () => Promise.resolve(preparedSwap());
    const client = { submitSorobanTransaction: () => Promise.reject(new Error(String(sent++))) };
    const own = new LocalAccountFeePayer(local, prepare);
    const channels = new ChannelsFeePayer(client, local.publicKey(), prepare);
    for (const payer of [own, channels, new FallbackFeePayer(channels, own)]) {
      await expect(payer.submit(chain, call, CAMP, signCamp, beforeSend)).rejects.toBe(stop);
    }
    expect(sent).toBe(0);
  });

  it("is handed to the fallback too", async () => {
    const refusing: FeePayer = {
      kind: "channels",
      submit: () => Promise.reject(new PluginExecutionError("refused", { code: "POOL_CAPACITY" })),
    };
    const both = new FallbackFeePayer(
      refusing,
      new LocalAccountFeePayer(local, () => Promise.resolve(preparedSwap())),
    );
    await expect(both.submit(noChain, call, CAMP, signCamp, beforeSend)).rejects.toBe(stop);
  });
});

describe("keeper buy after an unknown outcome", () => {
  const CAMP_A = contractId("camp-a");
  const good = {
    action: "buy",
    amount: 7 * 1e7,
    recheck_after_hours: 6,
    reason_code: "price_near_reference",
    note: "Pool price is near the target.",
  };

  async function runWithPayer(error: Error) {
    const double = chainDouble({ [CAMP_A]: { fuel: 50n * UNIT, amount: 20n * UNIT } });
    let attempts = 0;
    const failing: FeePayer = {
      kind: "channels",
      submit: () => {
        attempts++;
        return Promise.reject(error);
      },
    };
    const alerts: string[] = [];
    const model = scriptedModel(() => answer(good));
    const outcomes = await runKeeper({
      ...keeperOptions(double, failing, model.client, [CAMP_A]),
      alert: (event) => alerts.push(event),
    });
    return { outcomes, attempts, alerts };
  }

  it("no_second_attempt_after_unknown_outcome", async () => {
    const { outcomes, attempts, alerts } = await runWithPayer(
      new OutcomeUnknownError("Channels WAIT_TIMEOUT", "dd".repeat(32)),
    );
    expect(attempts).toBe(1);
    expect(outcomes).toEqual([{ camp: CAMP_A, result: "skipped", reason: "buy_outcome_unknown" }]);
    expect(alerts).toContain("buy_outcome_unknown");
  });

  it("a failure that proves nothing landed is retried once", async () => {
    const { outcomes, attempts } = await runWithPayer(new Error("rejected"));
    expect(attempts).toBe(2);
    expect(outcomes).toEqual([{ camp: CAMP_A, result: "skipped", reason: "buy_failed" }]);
  });
});

describe("submitBuy (the hosted keeper's buy, also used by npm run demo)", () => {
  const CAMP_A = contractId("camp-a");
  const pass = { buy_rule: 1, pay_rule: 2, max_price: MAX_PRICE, buys: 1 };

  /** A payer that fails its first `failures.length` submissions with those errors. */
  function payer(failures: Error[]) {
    const outMins: bigint[] = [];
    const p: FeePayer = {
      kind: "local",
      submit: (_chain, call) => {
        outMins.push(scValToNative(call.args[4] as xdr.ScVal) as bigint);
        const failure = failures.shift();
        if (failure !== undefined) return Promise.reject(failure);
        return Promise.resolve({ hash: "buy", ledger: 1, returnValue: null });
      },
    };
    return { p, outMins };
  }
  const buyer = (feePayer: FeePayer) => ({
    chain: chainDouble({}).chain,
    feePayer,
    config: campConfigOf(cfg),
    agent,
  });

  it("with one buy a period, quotes again and signs once more after a failure that bought nothing", async () => {
    const { p, outMins } = payer([new TransactionFailedError("ab")]);
    const heard: unknown[] = [];
    const result = await submitBuy(buyer(p), CAMP_A, pass, 10n * UNIT, (e) => heard.push(e));
    expect(result.hash).toBe("buy");
    expect(heard).toHaveLength(1);
    // out_min is the quote less 0.5% on both tries, and the landed one is returned.
    const quoted = (poolOut(10n * UNIT) * 9_950n) / 10_000n;
    expect(outMins).toEqual([quoted, quoted]);
    expect(result.outMin).toBe(quoted);
  });

  it("with room for two buys, does not sign again after a buy that landed and failed", async () => {
    // The failed buy's signature is public and still valid: beside a new one it could buy twice.
    const failed = new TransactionFailedError("ab", true);
    const landed = payer([failed]);
    const twoBuys = { ...pass, buys: 2 };
    await expect(submitBuy(buyer(landed.p), CAMP_A, twoBuys, 10n * UNIT)).rejects.toBe(failed);
    expect(landed.outMins).toHaveLength(1);
    // A send that never reached the ledger published nothing.
    const unsent = payer([new Error("send failed (TRY_AGAIN_LATER)")]);
    expect((await submitBuy(buyer(unsent.p), CAMP_A, twoBuys, 10n * UNIT)).hash).toBe("buy");
  });

  it("does not try again once the buy was found made, whatever a later read says", async () => {
    const chain = Object.assign(chainDouble({}).chain, {
      send: () => Promise.reject(new Error("must not send")),
    });
    const own = new LocalAccountFeePayer(local, () => Promise.resolve(preparedSwap()));
    let checks = 0;
    const confirmDue = () =>
      ++checks === 2 ? Promise.reject(new NotDueError()) : Promise.resolve();
    const heard: unknown[] = [];
    const buy = submitBuy(
      { ...buyer(own), chain },
      CAMP_A,
      pass,
      10n * UNIT,
      (e) => heard.push(e),
      confirmDue,
    );
    await expect(buy).rejects.toBeInstanceOf(NotDueError);
    expect(checks).toBe(2);
    expect(heard).toEqual([]);
  });

  it("never signs again after an unknown outcome, and stops after the second failure", async () => {
    const unknown = new OutcomeUnknownError("timeout", "cc".repeat(32));
    const once = payer([unknown]);
    await expect(submitBuy(buyer(once.p), CAMP_A, pass, 10n * UNIT)).rejects.toBe(unknown);
    expect(once.outMins).toHaveLength(1);

    const second = new Error("rejected again");
    const twice = payer([new Error("rejected"), second]);
    await expect(submitBuy(buyer(twice.p), CAMP_A, pass, 10n * UNIT)).rejects.toBe(second);
    expect(twice.outMins).toHaveLength(2);
  });
});

describe("model id from config", () => {
  it("KEEPER_MODEL, then the deployment file, then the default", () => {
    expect(modelFor(undefined, undefined)).toBe(DEFAULT_MODEL);
    expect(modelFor("claude-haiku-5-5", undefined)).toBe("claude-haiku-5-5");
    expect(modelFor("claude-haiku-5-5", "claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(() => modelFor("gpt; rm -rf", undefined)).toThrow(/not a model id/);
  });
});
