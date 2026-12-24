import { describe, expect, it } from "vitest";

import { holders, median, purchases, type Trade } from "./market.ts";

const UNIT = 10_000_000n;

describe("the counts of npm run market", () => {
  it("takes the middle value whatever the order", () => {
    expect(median([5n, 1n, 9n])).toBe(5n);
    expect(median([])).toBeNull();
  });

  it("counts accounts that hold nothing, dust and whole bonds apart", () => {
    expect(holders([0n, 1n, UNIT, 7n * UNIT, 100n * UNIT])).toEqual({
      listed: 5,
      holding: 4,
      oneOrMore: 3,
      median: 7n * UNIT,
    });
  });

  it("counts only trades that paid USDC as purchases, by buyer", () => {
    const trade = (trader: string, paid: string, amount: bigint): Trade => ({
      trader,
      paid,
      amount,
      at: "",
    });
    const trades = [trade("A", "USDC", 2n), trade("B", "USDC", 9n), trade("A", "USDC", 3n)];
    expect(purchases([...trades, trade("A", "USTRY", 50n)], "USDC")).toEqual({
      count: 3,
      median: 3n,
      traders: 2,
      top: ["A", 2],
    });
  });
});
