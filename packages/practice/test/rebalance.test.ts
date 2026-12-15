import { describe, expect, it } from "vitest";

import { isqrt, rebalancePlan } from "../src/rebalance.ts";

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
