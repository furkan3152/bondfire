/**
 * Two instances of the keeper at once, as for a moment during a redeploy.
 * Both read a camp before either has bought, so both sign a buy of the whole
 * cap; the payer below then applies what the contracts apply to the second
 * one. The refusals themselves are the contracts' (Rust tests of
 * `contracts/core`); here the camp must end up with one buy, and the losing
 * instance must neither sign again nor report a fault for the guard's 5214.
 * A plan with dip buying has room for a second buy: there the camp's buys,
 * read again once the transaction has its sequence number, and that number
 * itself stop the slower instance.
 */
import {
  SimulationError,
  TransactionFailedError,
  type ContractCall,
  type prepareCampCall,
} from "@bondfire/core";
import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { SWAP_IN_LEDGER, UNIT } from "../src/constants.ts";
import { LocalAccountFeePayer, type FeePayer } from "../src/fee-payer/index.ts";
import { runKeeper } from "../src/keeper.ts";
import {
  LEDGER,
  chainDouble,
  contractId,
  keeperOptions,
  type CampFixture,
} from "./ledger-double.ts";

const CAMP = contractId("camp-two");

/**
 * The camp's money and the three on-chain refusals, for buys that arrive
 * together: `sameLedger` puts both in one ledger, otherwise each has its own.
 * `codes` is what the RPC tells about the guard's refusal.
 */
function twoInstances(camp: CampFixture, sameLedger: boolean, codes = [SWAP_IN_LEDGER]) {
  const { fuel } = camp;
  const limit = camp.amount * BigInt(camp.buys ?? 1);
  const bought: { amount: bigint; ledger: number }[] = [];
  const signed: ContractCall[] = [];
  let arrived: () => void = () => undefined;
  const both = new Promise<void>((resolve) => (arrived = resolve));
  // Both buys land before the ledger that later reads see.
  let ledger = LEDGER - 10;
  const payer = (): FeePayer => ({
    kind: "local",
    submit: async (_chain, call) => {
      signed.push(call);
      if (signed.length === 2) arrived();
      await both;
      if (!sameLedger || signed.length > 2) ledger++;
      const amount = scValToNative(call.args[3] as xdr.ScVal) as bigint;
      if (bought.some((b) => b.ledger === ledger)) {
        throw new TransactionFailedError("ab".repeat(32), false, codes);
      }
      const spent = bought.reduce((sum, b) => sum + b.amount, 0n);
      if (spent + amount > limit) throw new SimulationError("Error(Contract, #3221)");
      if (spent + amount > fuel) throw new SimulationError("Error(Contract, #10)");
      bought.push({ amount, ledger });
      camp.fuel -= amount;
      camp.spent = [...(camp.spent ?? []), { amount, ledger_sequence: ledger }];
      return { hash: "cd".repeat(32), ledger, returnValue: null };
    },
  });
  const alerts: string[] = [];
  const run = () =>
    runKeeper({
      ...keeperOptions(chainDouble({ [CAMP]: camp }), payer(), null, [CAMP]),
      alert: (event) => alerts.push(event),
    });
  return { run, bought, signed, alerts };
}

/** The camp, what is bought once, and why the next run buys nothing. */
const cases: [string, CampFixture, bigint, string][] = [
  // 5 of the plan's 20 USDC stay due, and the camp has none.
  ["all its USDC", { fuel: 15n * UNIT, amount: 20n * UNIT }, 15n * UNIT, "below_min_buy"],
  ["its whole plan", { fuel: 50n * UNIT, amount: 20n * UNIT }, 20n * UNIT, "bought_this_period"],
];

describe("two instances buying for one camp", () => {
  for (const [what, camp, cap, after] of cases) {
    it(`in one ledger: ${what} is spent once, and the other has nothing to report`, async () => {
      const t = twoInstances({ ...camp }, true);
      const outcomes = (await Promise.all([t.run(), t.run()])).flat();
      expect(t.bought.map((b) => b.amount)).toEqual([cap]);
      expect(t.signed).toHaveLength(2);
      expect(outcomes.filter((o) => o.result === "bought")).toHaveLength(1);
      expect(outcomes).toContainEqual({ camp: CAMP, result: "skipped", reason: "already_bought" });
      expect(t.alerts).toEqual([]);
    });

    it(`in two ledgers: ${what} is spent once, also after the retry`, async () => {
      const t = twoInstances({ ...camp }, false);
      const outcomes = (await Promise.all([t.run(), t.run()])).flat();
      expect(t.bought.map((b) => b.amount)).toEqual([cap]);
      expect(outcomes.filter((o) => o.result === "bought")).toHaveLength(1);
      expect(outcomes).toContainEqual({ camp: CAMP, result: "skipped", reason: "already_bought" });
      expect(t.signed).toHaveLength(2);
      expect(await t.run()).toEqual([{ camp: CAMP, result: "skipped", reason: after }]);
    });

    it(`in one ledger, from an RPC that hides the code: ${what} is still spent once`, async () => {
      const t = twoInstances({ ...camp }, true, []);
      const outcomes = (await Promise.all([t.run(), t.run()])).flat();
      expect(t.bought.map((b) => b.amount)).toEqual([cap]);
      expect(t.signed).toHaveLength(2);
      expect(outcomes).toContainEqual({ camp: CAMP, result: "skipped", reason: "already_bought" });
    });
  }

  it("with room for a dip buy: the slower instance reads the first buy and does not sign", async () => {
    const camp: CampFixture = { fuel: 50n * UNIT, amount: 10n * UNIT, buys: 2, spent: [] };
    const double = chainDouble({ [CAMP]: camp });
    const base = double.chain.read.bind(double.chain);
    // The other instance's buy lands while this one takes its quote.
    Object.assign(double.chain, {
      read: async (contract: string, method: string, args: xdr.ScVal[] = []) => {
        const value = await base(contract, method, args);
        if (method === "estimate_swap") {
          camp.spent = [{ amount: 10n * UNIT, ledger_sequence: LEDGER }];
        }
        return value;
      },
    });
    const signed: ContractCall[] = [];
    const payer: FeePayer = {
      kind: "local",
      submit: (_chain, call) => {
        signed.push(call);
        return Promise.reject(new Error("must not sign"));
      },
    };
    const outcomes = await runKeeper(keeperOptions(double, payer, null, [CAMP]));
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
    expect(signed).toHaveLength(0);
  });

  it("with room for a dip buy and no shared fee account: the plan still bounds the period", async () => {
    // The gap the README names for Channels: the second regular buy takes the dip buy's place.
    const camp: CampFixture = { fuel: 50n * UNIT, amount: 10n * UNIT, buys: 2, spent: [] };
    const t = twoInstances(camp, false);
    await Promise.all([t.run(), t.run()]);
    expect(t.bought.map((b) => b.amount)).toEqual([10n * UNIT, 10n * UNIT]);
    expect(await t.run()).toEqual([
      { camp: CAMP, result: "skipped", reason: "bought_this_period" },
    ]);
  });

  it("with part of the amount still due: the slower instance does not buy more than is left", async () => {
    // 10 USDC a week, none bought. The other instance found 4 USDC and bought; then 50 arrived.
    const camp: CampFixture = { fuel: 50n * UNIT, amount: 10n * UNIT, buys: 2, spent: [] };
    const double = chainDouble({ [CAMP]: camp });
    const base = double.chain.read.bind(double.chain);
    Object.assign(double.chain, {
      read: async (contract: string, method: string, args: xdr.ScVal[] = []) => {
        const value = await base(contract, method, args);
        if (method === "estimate_swap") {
          camp.spent = [{ amount: 4n * UNIT, ledger_sequence: LEDGER }];
        }
        return value;
      },
    });
    const amounts: bigint[] = [];
    const payer: FeePayer = {
      kind: "local",
      submit: (_chain, call) => {
        amounts.push(scValToNative(call.args[3] as xdr.ScVal) as bigint);
        return Promise.resolve({ hash: "cd".repeat(32), ledger: LEDGER, returnValue: null });
      },
    };
    const run = () => runKeeper(keeperOptions(double, payer, null, [CAMP]));
    expect(await run()).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
    expect(amounts).toEqual([]);
    // The next run buys the 6 that are left.
    await run();
    expect(amounts).toEqual([6n * UNIT]);
  });

  it("does not take the camp's buys from a ledger older than the sequence number's", async () => {
    const camp: CampFixture = { fuel: 50n * UNIT, amount: 10n * UNIT, buys: 2, spent: [] };
    const double = chainDouble({ [CAMP]: camp });
    const base = double.chain.read.bind(double.chain);
    let newest = LEDGER;
    const other = [{ amount: 10n * UNIT, ledger_sequence: LEDGER + 1 }];
    // A server one ledger behind still shows no buy, unless a newer ledger is asked for.
    Object.defineProperty(double.chain, "newestLedger", { get: () => newest });
    Object.assign(double.chain, {
      read: (
        contract: string,
        method: string,
        args: xdr.ScVal[] = [],
        _source?: string,
        since = 0,
      ) => {
        camp.spent = since > LEDGER ? other : [];
        return base(contract, method, args);
      },
      send: () => Promise.reject(new Error("must not send")),
    });
    const prepare: typeof prepareCampCall = () => {
      // The sequence number is read from the ledger in which the other instance's buy landed.
      newest = LEDGER + 1;
      return Promise.resolve({} as unknown as Transaction);
    };
    const outcomes = await runKeeper(
      keeperOptions(double, new LocalAccountFeePayer(Keypair.random(), prepare), null, [CAMP]),
    );
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
  });

  /** When the other instance's buy, paid by the same fee account, lands. */
  const landings = {
    "before this one reads the sequence number": { sent: 0 },
    "after the sequence number, before the buys are read": { sent: 0 },
    "after the buys are read": { sent: 1 },
  };
  for (const [when, { sent }] of Object.entries(landings)) {
    it(`with the real local fee payer, the other buy landing ${when}: one regular buy`, async () => {
      const camp: CampFixture = { fuel: 50n * UNIT, amount: 10n * UNIT, buys: 2, spent: [] };
      const double = chainDouble({ [CAMP]: camp });
      const account = Keypair.random();
      let sequence = 41n;
      let landed = false;
      const otherBuyLands = (at: string) => {
        if (at !== when || landed) return;
        landed = true;
        sequence++;
        camp.spent = [{ amount: 10n * UNIT, ledger_sequence: LEDGER }];
      };
      const prepare: typeof prepareCampCall = async (_chain, payer, call) => {
        otherBuyLands("before this one reads the sequence number");
        const tx = new TransactionBuilder(new Account(payer, String(sequence)), {
          fee: BASE_FEE,
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(
            Operation.invokeContractFunction({
              contract: call.contract,
              function: call.method,
              args: call.args,
            }),
          )
          .setTimeout(30)
          .build();
        otherBuyLands("after the sequence number, before the buys are read");
        return Promise.resolve(tx);
      };
      let sends = 0;
      Object.assign(double.chain, {
        send: (tx: Transaction) => {
          sends++;
          otherBuyLands("after the buys are read");
          if (BigInt(tx.sequence) !== sequence + 1n) {
            return Promise.reject(new Error(`send failed (ERROR) for ${"ab".repeat(32)}`));
          }
          sequence++;
          camp.spent = [...(camp.spent ?? []), { amount: 10n * UNIT, ledger_sequence: LEDGER }];
          return Promise.resolve({ hash: "cd".repeat(32), ledger: LEDGER, returnValue: null });
        },
      });
      const alerts: string[] = [];
      const outcomes = await runKeeper({
        ...keeperOptions(double, new LocalAccountFeePayer(account, prepare), null, [CAMP]),
        alert: (event) => alerts.push(event),
      });
      expect(landed).toBe(true);
      expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
      expect(camp.spent).toHaveLength(1);
      expect(sends).toBe(sent);
      expect(alerts).toEqual([]);
    });
  }

  it("reads 5214 from a simulation too, and signs once", async () => {
    let attempts = 0;
    const alerts: string[] = [];
    const refused: FeePayer = {
      kind: "local",
      submit: () => {
        attempts++;
        return Promise.reject(new SimulationError("HostError: Error(Auth, InvalidAction)", [5214]));
      },
    };
    const double = chainDouble({ [CAMP]: { fuel: 15n * UNIT, amount: 20n * UNIT } });
    const outcomes = await runKeeper({
      ...keeperOptions(double, refused, null, [CAMP]),
      alert: (event) => alerts.push(event),
    });
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
    expect(attempts).toBe(1);
    expect(alerts).toEqual([]);
  });
});
