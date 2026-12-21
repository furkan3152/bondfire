/**
 * The read phase of a keeper run: several camps at once, in order, and
 * without the event scan when no model is asked. `buysPerRun: 0` reads and
 * reports every camp and signs nothing (the mainnet service, switched off).
 */
import { scValToNative } from "@stellar/stellar-sdk";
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
  camps.map((c, i) => [c, { fuel: i % 3 === 0 ? 0n : 5n * UNIT, weeklyLimit: 10n * UNIT }]),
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
