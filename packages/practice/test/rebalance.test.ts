import type { Chain } from "@bondfire/core";
import { dipLimit } from "@bondfire/keeper";
import { Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { isqrt, makeDip, rebalance, rebalancePlan } from "../src/rebalance.ts";

const UNIT = 10_000_000n;

/** Applies a constant-product swap with a fee, as the pool does. */
function swap(inR: bigint, outR: bigint, amountIn: bigint, feeBps = 30n) {
  const effective = (amountIn * (10_000n - feeBps)) / 10_000n;
  const out = (outR * effective) / (inR + effective);
  return { inR: inR + amountIn, outR: outR - out };
}

describe("rebalancer", () => {
  it("integer square root", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 99n, 100n, 10n ** 30n + 7n]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });

  it("does nothing inside the dead band", () => {
    expect(rebalancePlan(1_083_620n * UNIT, 1_000_000n * UNIT, 10_836_200n)).toBeNull();
    expect(rebalancePlan(1_084_000n * UNIT, 1_000_000n * UNIT, 10_836_200n)).toBeNull();
  });

  it("brings an expensive pool back to the target", () => {
    const usdc = 2_000n * UNIT;
    const ustry = 1_700n * UNIT; // 1.1765 per USTRY
    const target = 10_836_200n;
    const plan = rebalancePlan(usdc, ustry, target);
    expect(plan?.sell).toBe("ustry");
    if (!plan) return;
    const after = swap(ustry, usdc, plan.amountIn);
    const price = (after.outR * UNIT) / after.inR;
    expect(Number(price - target)).toBeLessThan(Number((2n * target) / 10_000n)); // within 2 bp: the fee gross-up is an approximation
    expect(Number(target - price)).toBeLessThan(Number((2n * target) / 10_000n));
  });

  it("brings a cheap pool back to the target", () => {
    const usdc = 1_900n * UNIT;
    const ustry = 1_900n * UNIT; // 1.0 per USTRY
    const target = 10_836_200n;
    const plan = rebalancePlan(usdc, ustry, target);
    expect(plan?.sell).toBe("usdc");
    if (!plan) return;
    const after = swap(usdc, ustry, plan.amountIn);
    const price = (after.inR * UNIT) / after.outR;
    expect(Math.abs(Number(price - target))).toBeLessThan(Number((2n * target) / 10_000n));
  });

  it("refuses an empty pool", () => {
    expect(() => rebalancePlan(0n, 1n, 1n)).toThrow();
  });
});

/** The practice pool as a constant-product pool with its 0.3% fee, and a trader with plenty of both. */
function practicePool(usdc: bigint, ustry: bigint) {
  const id = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
  const ref = { pool: id(1), usdc: id(2), ustry: id(3), usdcIdx: 0, ustryIdx: 1 };
  const reserves: [bigint, bigint] = [usdc, ustry];
  const swaps: { sold: "usdc" | "ustry"; amountIn: bigint }[] = [];
  const trade = (args: xdr.ScVal[]) => {
    const [inIdx, , amountIn] = args.map((a) => scValToNative(a) as unknown) as [
      0 | 1,
      0 | 1,
      bigint,
    ];
    return { inIdx, amountIn, ...swap(reserves[inIdx], reserves[inIdx === 0 ? 1 : 0], amountIn) };
  };
  const chain = {
    read: (_contract: string, method: string, args: xdr.ScVal[] = []) => {
      if (method === "get_reserves") return Promise.resolve([...reserves]);
      if (method === "balance") return Promise.resolve(1_000_000n * UNIT);
      const t = trade(args);
      return Promise.resolve(reserves[t.inIdx === 0 ? 1 : 0] - t.outR);
    },
    invoke: (_from: unknown, _contract: string, _method: string, args: xdr.ScVal[]) => {
      const t = trade(args.slice(1));
      reserves[t.inIdx] = t.inR;
      reserves[t.inIdx === 0 ? 1 : 0] = t.outR;
      swaps.push({ sold: t.inIdx === 0 ? "usdc" : "ustry", amountIn: t.amountIn });
      return Promise.resolve({ hash: "ab".repeat(32) });
    },
  } as unknown as Chain;
  /** The full price of a buy of `amount` USDC, pool fee included. */
  const priceOf = (amount: bigint) =>
    (amount * UNIT) / (reserves[1] - swap(reserves[0], reserves[1], amount).outR);
  return { chain, ref, swaps, priceOf, trader: Keypair.random() };
}

describe("a dip on the practice pool", () => {
  const TARGET = 11_068_000n;
  /** The testnet pool's size on 22 Dec 2026. */
  const atTarget = () => practicePool(1_966n * UNIT, 1_776n * UNIT);
  const limit = dipLimit(
    {
      nav: null,
      age_seconds: null,
      reference_price: Number(TARGET),
      reference_source: "testnet_rebalancer_target",
    },
    "testnet",
  );
  if (limit === null) throw new Error("no limit");

  it("is made by selling practice bonds, deep enough for a 25 USDC dip buy, and only once", async () => {
    const p = atTarget();
    expect(p.priceOf(UNIT)).toBeGreaterThan(limit);
    await makeDip(p.chain, p.ref, p.trader, TARGET);
    expect(p.swaps.map((s) => s.sold)).toEqual(["ustry"]);
    expect(p.priceOf(25n * UNIT)).toBeLessThan(limit);
    expect((await makeDip(p.chain, p.ref, p.trader, TARGET)).hash).toBeNull();
    expect(p.swaps).toHaveLength(1);
  });

  it("is left for a keeper turn to see, and ended by the rebalance after the run", async () => {
    const p = atTarget();
    await makeDip(p.chain, p.ref, p.trader, TARGET);
    expect((await rebalance(p.chain, p.ref, p.trader, TARGET, "above")).hash).toBeNull();
    expect(p.priceOf(10n * UNIT)).toBeLessThan(limit);
    await rebalance(p.chain, p.ref, p.trader, TARGET);
    expect(p.swaps.map((s) => s.sold)).toEqual(["ustry", "usdc"]);
    expect(p.priceOf(UNIT)).toBeGreaterThan(limit);
  });

  it("does not stop a pool above the target from being moved back before a turn", async () => {
    const p = practicePool(2_100n * UNIT, 1_700n * UNIT);
    const r = await rebalance(p.chain, p.ref, p.trader, TARGET, "above");
    expect(p.swaps.map((s) => s.sold)).toEqual(["ustry"]);
    expect(Number(r.priceAfter - TARGET)).toBeLessThan(Number(TARGET) / 1000);
  });
});
