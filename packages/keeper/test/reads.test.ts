/**
 * The read phase of a keeper run: several camps at once, in order, and
 * without the event scan when no model is asked. `buysPerRun: 0` reads and
 * reports every camp and signs nothing (the mainnet service, switched off).
 */
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { runKeeper } from "../src/keeper.ts";
import { mapAtOnce } from "../src/reader.ts";
import { UNIT } from "../src/constants.ts";
import {
  answer,
  chainDouble,
  contractId,
  keeperOptions,
  recordingFeePayer,
  scriptedModel,
} from "./ledger-double.ts";

const camps = Array.from({ length: 12 }, (_, i) => contractId(`camp ${String(i)}`));
const fixtures = Object.fromEntries(
  // Every third camp has nothing to spend.
  camps.map((c, i) => [c, { fuel: i % 3 === 0 ? 0n : 5n * UNIT, amount: 10n * UNIT }]),
);

describe("mapAtOnce", () => {
  it("keeps the order and never runs more than the limit", async () => {
    let running = 0;
    let most = 0;
    const out = await mapAtOnce([5, 1, 4, 2, 3], 2, async (n) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });
});

describe("the factory's list of camps", () => {
  /** A factory that made `made`, whose reads of the indexes in `broken` fail. */
  function factory(made: string[], broken: Set<number>) {
    const double = chainDouble(fixtures);
    const base = double.chain.read.bind(double.chain);
    const read: number[] = [];
    Object.assign(double.chain, {
      read: (contract: string, method: string, args: xdr.ScVal[] = []) => {
        if (method === "vault_count") return Promise.resolve(made.length);
        if (method !== "vault_at") return base(contract, method, args);
        const i = scValToNative(args[0] as xdr.ScVal) as number;
        read.push(i);
        return broken.has(i) ? Promise.reject(new Error("fetch failed")) : Promise.resolve(made[i]);
      },
    });
    const run = async () => {
      read.length = 0;
      const alerts: unknown[] = [];
      const outcomes = await runKeeper({
        ...keeperOptions(double, recordingFeePayer(), null),
        alert: (event, detail) => alerts.push({ event, ...detail }),
      });
      return { read: [...read], alerts, camps: outcomes.map((o) => o.camp).sort() };
    };
    return { run };
  }

  it("serves the other camps when one index cannot be read, and reads only what it does not know", async () => {
    const made = camps.slice(0, 5);
    const broken = new Set([2]);
    const { run } = factory(made, broken);
    const first = await run();
    expect(first.camps).toEqual(made.filter((_, i) => i !== 2).sort());
    expect(first.alerts).toEqual([{ event: "rpc_error", vault_index: 2, error: "Error" }]);

    broken.clear();
    made.push(camps[5] as string);
    const second = await run();
    expect(second.read).toEqual([2, 5]);
    expect(second.camps).toEqual([...made].sort());
    expect(second.alerts).toEqual([]);
  });
});

describe("runKeeper without a model", () => {
  it("buys for every ready camp without scanning events", async () => {
    const double = chainDouble(fixtures);
    (double.chain.rpc as { getEvents: unknown }).getEvents = () =>
      Promise.reject(new Error("request exceeded processing limit threshold"));
    const payer = recordingFeePayer();
    const outcomes = await runKeeper(keeperOptions(double, payer, null, camps));
    const ready = camps.filter((_, i) => i % 3 !== 0);
    expect(payer.calls.map((c) => c.args[0] && (scValToNative(c.args[0]) as string))).toEqual(
      ready,
    );
    expect(outcomes.filter((o) => o.result === "skipped").map((o) => o.camp)).toEqual(
      camps.filter((_, i) => i % 3 === 0),
    );
  });

  it("still scans events when a model may be asked", async () => {
    const double = chainDouble(fixtures);
    let scans = 0;
    (double.chain.rpc as { getEvents: unknown }).getEvents = () => {
      scans++;
      return Promise.resolve({ events: [], cursor: "" });
    };
    const { client } = scriptedModel(() => answer("not json"));
    await runKeeper(keeperOptions(double, recordingFeePayer(), client, camps));
    expect(scans).toBeGreaterThan(0);
  });

  it("signs nothing when the run has no buys", async () => {
    const payer = recordingFeePayer();
    const options = keeperOptions(chainDouble(fixtures), payer, null, camps);
    const outcomes = await runKeeper({ ...options, buysPerRun: 0 });
    expect(payer.calls).toEqual([]);
    expect(outcomes.filter((o) => "reason" in o && o.reason === "run_budget")).toHaveLength(8);
  });
});
