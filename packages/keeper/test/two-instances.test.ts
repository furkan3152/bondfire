/**
 * Two instances of the keeper at once, as for a moment during a redeploy.
 * Both read a camp before either has bought, so both sign a buy of the whole
 * cap; the payer below then applies what the contracts apply to the second
 * one. The refusals themselves are the contracts' (Rust tests of
 * `contracts/core`); here the camp must end up with one buy, and the losing
 * instance must neither sign again nor report a fault for the guard's 5214.
 */
import { SimulationError, TransactionFailedError, type ContractCall } from "@bondfire/core";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { SWAP_IN_LEDGER, UNIT } from "../src/constants.ts";
import type { FeePayer } from "../src/fee-payer/index.ts";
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
  const { fuel, weeklyLimit } = camp;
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
      if (spent + amount > weeklyLimit) throw new SimulationError("Error(Contract, #3221)");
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

const cases: [string, CampFixture, bigint][] = [
  ["all its USDC", { fuel: 15n * UNIT, weeklyLimit: 20n * UNIT }, 15n * UNIT],
  ["its whole weekly limit", { fuel: 50n * UNIT, weeklyLimit: 20n * UNIT }, 20n * UNIT],
];

describe("two instances buying for one camp", () => {
  for (const [what, camp, cap] of cases) {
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
      expect(await t.run()).toEqual([{ camp: CAMP, result: "skipped", reason: "below_min_buy" }]);
    });

    it(`in one ledger, from an RPC that hides the code: ${what} is still spent once`, async () => {
      const t = twoInstances({ ...camp }, true, []);
      const outcomes = (await Promise.all([t.run(), t.run()])).flat();
      expect(t.bought.map((b) => b.amount)).toEqual([cap]);
      expect(t.signed).toHaveLength(3);
      expect(outcomes).toContainEqual({ camp: CAMP, result: "skipped", reason: "buy_failed" });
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
    const double = chainDouble({ [CAMP]: { fuel: 15n * UNIT, weeklyLimit: 20n * UNIT } });
    const outcomes = await runKeeper({
      ...keeperOptions(double, refused, null, [CAMP]),
      alert: (event) => alerts.push(event),
    });
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "already_bought" }]);
    expect(attempts).toBe(1);
    expect(alerts).toEqual([]);
  });
});
