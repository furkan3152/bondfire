/**
 * The NAV limit of a mainnet buy: with a fresh NAV the keeper pays at most
 * 1% over it, whatever the owner's ceiling allows, and without one it buys
 * nothing. The price is tested before the decision, again before the
 * signature, and `out_min` carries it to the pool. Testnet has no feed for
 * its stand-in bond and keeps its rule.
 */
import type { Chain } from "@bondfire/core";
import { minOutFloor } from "@bondfire/core";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { referenceFor } from "../src/config.ts";
import { NAV_MAX_AGE, UNIT } from "../src/constants.ts";
import type { NavView } from "../src/decider.ts";
import { navLimit, runKeeper, type KeeperOptions } from "../src/keeper.ts";
import {
  answer,
  cfg,
  chainDouble,
  contractId,
  keeperOptions,
  recordingFeePayer,
  scriptedModel,
} from "./ledger-double.ts";

const CAMP = contractId("camp-nav");
const CAP = 20n * UNIT;
/** NAV 1.10, so the limit is 1.111; the owner's ceiling is 1.20. */
const NAV = 11_000_000;
const LIMIT = 11_110_000n;

const nav = (over: Partial<NavView> = {}): NavView => ({
  nav: NAV,
  age_seconds: 3600,
  reference_price: NAV,
  reference_source: "redstone_nav",
  ...over,
});

/** One mainnet run for one camp; the pool asks `prices[i]` at the i-th quote, then the last one. */
async function run(prices: bigint[], over: Partial<KeeperOptions> = {}) {
  const double = chainDouble({ [CAMP]: { fuel: 50n * UNIT, weeklyLimit: CAP } });
  const base = double.chain.read.bind(double.chain);
  let quotes = 0;
  const read = (contract: string, method: string, args: xdr.ScVal[] = []) => {
    if (method !== "estimate_swap") return base(contract, method, args);
    const price = prices[Math.min(quotes++, prices.length - 1)] ?? 0n;
    return Promise.resolve(((scValToNative(args[2] as xdr.ScVal) as bigint) * UNIT) / price);
  };
  Object.assign(double.chain, { read });
  const payer = recordingFeePayer();
  const alerts: string[] = [];
  const [outcome] = await runKeeper({
    ...keeperOptions(double, payer, null, [CAMP]),
    cfg: { ...cfg, network: "mainnet" },
    reference: () => Promise.resolve(nav()),
    alert: (event) => alerts.push(event),
    ...over,
  });
  const outMins = payer.calls.map((c) => scValToNative(c.args[4] as xdr.ScVal) as bigint);
  return { outcome, outMins, alerts };
}

describe("a mainnet buy against the NAV", () => {
  it("buys at a normal price over the NAV", async () => {
    const { outcome, outMins } = await run([11_022_000n]);
    expect(outcome?.result).toBe("bought");
    expect(outMins).toHaveLength(1);
  });

  it("skips a price more than 1% over the NAV, though the owner's ceiling allows it", async () => {
    const { outcome, outMins, alerts } = await run([11_120_000n]);
    expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "price_above_nav" });
    expect(outMins).toEqual([]);
    expect(alerts).toEqual(["price_above_nav"]);
  });

  it("names the owner's ceiling when the price is above both", async () => {
    const { outcome } = await run([12_500_000n]);
    expect(outcome).toMatchObject({ reason: "price_above_cap" });
  });

  it("checks the price again before it signs", async () => {
    const { outcome, outMins, alerts } = await run([11_022_000n, 11_120_000n]);
    expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "price_above_nav" });
    expect(outMins).toEqual([]);
    expect(alerts).toEqual(["price_above_nav"]);
  });

  it("binds out_min to the limit when the quote less 0.5% is looser", async () => {
    const { outcome, outMins } = await run([11_100_000n]);
    expect(outcome?.result).toBe("bought");
    expect(outMins).toEqual([minOutFloor(CAP, LIMIT)]);
  });

  it("buys nothing with a stale, missing, unreadable or future NAV", async () => {
    const references: KeeperOptions["reference"][] = [
      () => Promise.resolve(nav({ age_seconds: NAV_MAX_AGE + 1 })),
      () => Promise.resolve(nav({ age_seconds: -1 })),
      () => Promise.resolve(nav({ nav: null })),
      () => Promise.reject(new Error("no feed")),
    ];
    for (const reference of references) {
      const { outcome, outMins } = await run([11_000_000n], { reference });
      expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "nav_stale" });
      expect(outMins).toEqual([]);
    }
  });

  it("does not ask a model about a price it may not pay", async () => {
    const { client, requests } = scriptedModel(() => answer("must not be asked"));
    const { outcome } = await run([11_120_000n], { anthropic: client });
    expect(outcome).toMatchObject({ reason: "price_above_nav" });
    expect(requests).toHaveLength(0);
  });

  it("leaves testnet as it was", async () => {
    const { outcome } = await run([11_900_000n], { cfg });
    expect(outcome?.result).toBe("bought");
  });
});

describe("navLimit", () => {
  it("is the NAV plus 1% up to the last second of a fresh reading", () => {
    expect(navLimit(nav({ age_seconds: NAV_MAX_AGE }))).toBe(LIMIT);
    expect(navLimit(nav({ age_seconds: 0 }))).toBe(LIMIT);
    expect(navLimit(null)).toBeNull();
    expect(navLimit(nav({ nav: 0 }))).toBeNull();
  });

  it("refuses the feed's own reading when it is ahead of the clock", async () => {
    const at = (offset: number) => {
      const timestamp = BigInt(Math.floor(Date.now() / 1000) + offset);
      const read = (_feed: string, method: string) =>
        Promise.resolve(method === "decimals" ? 8 : { price: 110_000_000n, timestamp });
      return referenceFor("mainnet", { read } as unknown as Chain)();
    };
    expect(navLimit(await at(-3600))).toBe(LIMIT);
    expect(navLimit(await at(3600))).toBeNull();
  });
});
