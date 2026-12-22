/**
 * Dip buying through the whole keeper run: one more buy in the period, only
 * when the full price of that buy (what the pool quotes, fee included) is at
 * least 0.25% under the bond's value, and nothing when the value is unknown.
 */
import { minOutFloor, type Chain } from "@bondfire/core";
import { LEDGER_SECONDS, PERIOD_DAY, PERIOD_WEEK } from "@bondfire/core/entry";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { NAV_MAX_AGE, UNIT } from "../src/constants.ts";
import type { NavView } from "../src/decider.ts";
import { dipLimit, previewDecision, runKeeper, type KeeperOptions } from "../src/keeper.ts";
import { LedgerClock, campWaiting, readCamp } from "../src/reader.ts";
import {
  LEDGER,
  answer,
  cfg,
  chainDouble,
  contractId,
  keeperOptions,
  recordingFeePayer,
  scriptedModel,
  type CampFixture,
} from "./ledger-double.ts";

const CAMP = contractId("camp-dip");
const VALUE = 11_000_000;
/** 0.25% under 1.10. */
const LIMIT = 10_972_500n;
const A = 10n * UNIT;
const regularMade = [{ amount: A, ledger_sequence: LEDGER - 50 }];
const withDip: CampFixture = { fuel: 50n * UNIT, amount: A, buys: 2, spent: regularMade };

const mainnetNav = (over: Partial<NavView> = {}): NavView => ({
  nav: VALUE,
  age_seconds: 3600,
  reference_price: VALUE,
  reference_source: "redstone_nav",
  ...over,
});

/** A camp with the pool at `prices` (the i-th quote, then the last one). */
function setup(camp: CampFixture, prices: bigint[], over: Partial<KeeperOptions> = {}) {
  const double = chainDouble({ [CAMP]: camp });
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
  const options: KeeperOptions = {
    ...keeperOptions(double, payer, null, [CAMP]),
    alert: (event) => alerts.push(event),
    ...over,
  };
  const signed = () =>
    payer.calls.map((c) => c.args.slice(3).map((a) => scValToNative(a) as bigint));
  return { options, alerts, signed };
}

/** The chain with a pass that opened `ago` ledgers ago, for a camp whose guard has no buy. */
function opened(chain: Chain, ago: number): Chain {
  const base = chain.read.bind(chain);
  const read = async (contract: string, method: string, args: xdr.ScVal[] = []) => {
    const value = await base(contract, method, args);
    return method === "rule" ? { ...(value as object), not_before: LEDGER - ago } : value;
  };
  return Object.assign(chain, { read });
}

async function run(camp: CampFixture, prices: bigint[], over: Partial<KeeperOptions> = {}) {
  const s = setup(camp, prices, over);
  const [outcome] = await runKeeper(s.options);
  return { outcome, alerts: s.alerts, signed: s.signed() };
}
const mainnet = (reference: KeeperOptions["reference"]): Partial<KeeperOptions> => ({
  cfg: { ...cfg, network: "mainnet" },
  reference,
});

describe("the buy on a dip", () => {
  it("buys once more under the limit, says so in the record and marks the amount", async () => {
    const { outcome, signed } = await run(withDip, [10_960_000n]);
    if (outcome?.result !== "bought") throw new Error("not bought");
    expect(outcome.kind).toBe("dip");
    expect(outcome.record.record).toMatchObject({
      kind: "dip",
      action: "buy",
      amount: A - 1n,
      inputs: { amount: A, buys: 2, cap: A - 1n },
    });
    // out_min holds the pool to the dip price, tighter than the quote less 0.5%.
    expect(signed).toEqual([[A - 1n, minOutFloor(A - 1n, LIMIT)]]);
  });

  it("draws the line at 0.25% under the value", async () => {
    expect((await run(withDip, [LIMIT - 1n])).outcome?.result).toBe("bought");
    const { outcome, signed, alerts } = await run(withDip, [LIMIT + 1n]);
    expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "no_dip" });
    expect(signed).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("checks the price again before it signs", async () => {
    const { outcome, signed, alerts } = await run(withDip, [10_900_000n, 10_990_000n]);
    expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "no_dip" });
    expect(signed).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("does not buy a second time without dip buying, or a third time with it", async () => {
    const once = await run({ ...withDip, buys: 1 }, [10_000_000n]);
    expect(once.outcome).toMatchObject({ reason: "bought_this_period" });
    const both = [...regularMade, { amount: A - 1n, ledger_sequence: LEDGER - 20 }];
    const twice = await run({ ...withDip, spent: both }, [10_000_000n]);
    expect(twice.outcome).toMatchObject({ reason: "bought_this_period" });
    expect([...once.signed, ...twice.signed]).toEqual([]);
  });

  it("makes the regular buy first, at a dip price too, and never above the amount", async () => {
    const { outcome, signed } = await run({ ...withDip, spent: [] }, [10_900_000n]);
    expect(outcome).toMatchObject({ result: "bought", kind: "regular" });
    expect(signed.map(([amount]) => amount)).toEqual([A]);
  });

  it("buys the last remainder of 1 USDC or more, and nothing under it", async () => {
    const last = await run({ ...withDip, spent: [], fuel: 3n * UNIT }, [11_000_000n]);
    expect(last.signed.map(([amount]) => amount)).toEqual([3n * UNIT]);
    const dust = await run({ ...withDip, spent: [], fuel: UNIT - 1n }, [11_000_000n]);
    expect(dust.outcome).toMatchObject({ reason: "below_min_buy" });
  });

  it("makes no dip buy of exactly 1 USDC, which would be read as a regular one", async () => {
    const one = await run(
      { ...withDip, amount: UNIT, spent: [{ amount: UNIT, ledger_sequence: LEDGER - 100 }] },
      [10_000_000n],
    );
    expect(one.outcome).toMatchObject({ reason: "below_min_buy" });
    const rest = await run({ ...withDip, fuel: UNIT }, [10_000_000n]);
    expect(rest.outcome).toMatchObject({ reason: "below_min_buy" });
    expect([...one.signed, ...rest.signed]).toEqual([]);
    const least = await run({ ...withDip, fuel: UNIT + 1n }, [10_000_000n]);
    expect(least.signed.map(([amount]) => amount)).toEqual([UNIT + 1n]);
  });

  it("buys no dip when the bond's value cannot be read", async () => {
    const down = () => Promise.reject(new Error("no feed"));
    const { outcome, signed, alerts } = await run(withDip, [9_000_000n], { reference: down });
    expect(outcome).toEqual({ camp: CAMP, result: "skipped", reason: "nav_stale" });
    expect(signed).toEqual([]);
    expect(alerts).toEqual(["nav_unreadable"]);
  });

  it("uses the fresh NAV on mainnet, and nothing else", async () => {
    const good = await run(
      withDip,
      [10_900_000n],
      mainnet(() => Promise.resolve(mainnetNav())),
    );
    expect(good.outcome).toMatchObject({ result: "bought", kind: "dip" });
    // Within 1% over NAV is good enough for a regular buy, not for a dip.
    const dear = await run(
      withDip,
      [11_020_000n],
      mainnet(() => Promise.resolve(mainnetNav())),
    );
    expect(dear.outcome).toMatchObject({ reason: "no_dip" });
    for (const bad of [{ age_seconds: NAV_MAX_AGE + 1 }, { age_seconds: -1 }, { nav: null }]) {
      const { outcome, signed } = await run(
        withDip,
        [9_000_000n],
        mainnet(() => Promise.resolve(mainnetNav(bad))),
      );
      expect(outcome).toMatchObject({ reason: "nav_stale" });
      expect(signed).toEqual([]);
    }
  });

  it("previews the dip without buying", async () => {
    const cheap = setup(withDip, [10_900_000n]);
    expect(await previewDecision(cheap.options, CAMP)).toMatchObject({
      result: "decided",
      kind: "dip",
      amount: A - 1n,
    });
    const normal = setup(withDip, [11_000_000n]);
    expect(await previewDecision(normal.options, CAMP)).toMatchObject({ reason: "no_dip" });
    expect([...cheap.signed(), ...normal.signed()]).toEqual([]);
  });

  it("serves regular buys before dip buys when a run has few buys", async () => {
    const other = contractId("camp-regular");
    // The dip camp bought last, longest ago; the daily camp's regular buy is due again.
    const weekly = { ...withDip, spent: [{ amount: A, ledger_sequence: LEDGER - 50_000 }] };
    const daily = { fuel: A, amount: A, period: PERIOD_DAY };
    const double = chainDouble({ [CAMP]: weekly, [other]: daily });
    const outcomes = await runKeeper({
      ...keeperOptions(double, recordingFeePayer(), null, [CAMP, other]),
      buysPerRun: 1,
      // Every quote is a dip here.
      reference: () =>
        Promise.resolve({
          nav: null,
          age_seconds: null,
          reference_price: 11_900_000,
          reference_source: "testnet_rebalancer_target",
        }),
    });
    // One buy a run leaves none for a camp that never bought; both have bought.
    expect(outcomes.map((o) => [o.camp, o.result])).toEqual([
      [other, "bought"],
      [CAMP, "skipped"],
    ]);
  });
});

describe("the model and a dip", () => {
  const buyAll = (amount: bigint) =>
    answer({
      action: "buy",
      amount: Number(amount),
      recheck_after_hours: 1,
      reason_code: "price_near_reference",
      note: "Cheap today.",
    });

  it("is asked about the dip only when there is one, and is told which buy it is", async () => {
    const none = scriptedModel(() => new Error("must not be asked"));
    const { outcome } = await run(withDip, [11_000_000n], { anthropic: none.client });
    expect(outcome).toMatchObject({ reason: "no_dip" });
    expect(none.requests).toHaveLength(0);

    const model = scriptedModel((i) =>
      i === 0
        ? {
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "t",
                name: "get_camp_state",
                input: { camp_alias: "camp-0" },
              },
            ],
          }
        : buyAll(6n * UNIT),
    );
    const dip = await run(withDip, [10_900_000n], { anthropic: model.client });
    expect(JSON.stringify(model.requests[1])).toContain('\\"buy_kind\\":\\"dip\\"');
    // Its amount gets the mark too.
    expect(dip.signed.map(([amount]) => amount)).toEqual([6n * UNIT - 1n]);
    // Asked for 1 USDC, which cannot carry it, the keeper buys one unit more.
    const small = scriptedModel(() => buyAll(UNIT));
    const least = await run(withDip, [10_900_000n], { anthropic: small.client });
    expect(least.signed.map(([amount]) => amount)).toEqual([UNIT + 1n]);
  });

  it("is asked about a dip although it asked to look at the regular buy again later", async () => {
    const model = scriptedModel(() => buyAll(A));
    const s = setup(withDip, [10_900_000n], { anthropic: model.client });
    const wait = { action: "wait", amount: 0, recheck_after_hours: 24, note: "Wait." };
    const before = setup({ ...withDip, spent: [] }, [10_900_000n], {
      anthropic: scriptedModel(() => answer({ ...wait, reason_code: "premium_high" })).client,
      log: s.options.log,
      // The model is asked about a regular buy only while it has not waited long.
      chain: opened(setup({ ...withDip, spent: [] }, [10_900_000n]).options.chain, 100),
    });
    expect((await runKeeper(before.options))[0]).toMatchObject({ result: "waited" });
    // The next run is a few ledgers later on a real chain; the record's order needs it here.
    s.options.log.accepts = () => null;
    expect((await runKeeper(s.options))[0]).toMatchObject({ result: "bought", kind: "dip" });
    expect(model.requests).toHaveLength(1);
  });

  it("cannot spend more than the plan's amount; the rule then decides, at once", async () => {
    const model = scriptedModel(() => buyAll(20n * UNIT));
    const { outcome, signed } = await run(withDip, [10_900_000n], { anthropic: model.client });
    expect(outcome).toMatchObject({
      result: "bought",
      record: { record: { decider: "rule", cause: "model_invalid", kind: "dip" } },
    });
    expect(signed.map(([amount]) => amount)).toEqual([A - 1n]);
  });
});

describe("a plan the deployment does not know", () => {
  it("is not served: other limits than the pass, or an older vault's pass", async () => {
    const wrong: [string, object][] = [
      ["get_spending_limit_data", { spending_limit: 3n * A }],
      ["get_spending_limit_data", { period_ledgers: 17_280 }],
      ["keeper", { period: 1_000 }],
      ["keeper", { buys: 3 }],
      ["keeper", { amount: undefined, weekly_limit: A }],
    ];
    for (const [what, change] of wrong) {
      const s = setup({ ...withDip, spent: [] }, [10_900_000n]);
      const base = s.options.chain.read.bind(s.options.chain);
      Object.assign(s.options.chain, {
        read: async (contract: string, method: string, args: xdr.ScVal[] = []) => {
          const value = await base(contract, method, args);
          return method === what ? { ...(value as object), ...change } : value;
        },
      });
      expect(await runKeeper(s.options)).toEqual([
        { camp: CAMP, result: "skipped", reason: "camp_mismatch" },
      ]);
      expect(s.signed()).toEqual([]);
    }
  });
});

describe("how long a regular buy has waited", () => {
  const waited = async (camp: CampFixture, change = (chain: Chain) => chain) => {
    const chain = change(chainDouble({ [CAMP]: camp }).chain);
    const state = await readCamp(chain, cfg, CAMP, LEDGER);
    if ("skip" in state) throw new Error(state.skip);
    return campWaiting(chain, cfg, state, new LedgerClock(chain));
  };

  it("counts from the end of the last regular buy's period, though the plan had room before", async () => {
    const spent = [{ amount: A, ledger_sequence: LEDGER - PERIOD_WEEK - 40 }];
    expect(await waited({ ...withDip, spent })).toBe(40 * LEDGER_SECONDS);
  });

  it("counts from the opening of a new pass", async () => {
    expect(await waited({ ...withDip, spent: [] }, (c) => opened(c, 30))).toBe(30 * LEDGER_SECONDS);
  });
});

describe("dipLimit", () => {
  it("takes the network's own value and no other", () => {
    const target: NavView = {
      nav: null,
      age_seconds: null,
      reference_price: VALUE,
      reference_source: "testnet_rebalancer_target",
    };
    expect(dipLimit(target, "testnet")).toBe(LIMIT);
    expect(dipLimit(mainnetNav(), "mainnet")).toBe(LIMIT);
    expect(dipLimit(target, "mainnet")).toBeNull();
    expect(dipLimit(null, "testnet")).toBeNull();
    expect(dipLimit({ ...target, reference_price: 0 }, "testnet")).toBeNull();
  });
});
