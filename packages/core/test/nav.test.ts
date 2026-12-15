import { describe, expect, it } from "vitest";

import { navFromFeed } from "../src/nav.ts";

describe("RedStone NAV decoding (raw map, see DESIGN)", () => {
  it("converts the day-0 mainnet read to 7 decimals", () => {
    // `lastprice` returned {price: 108362000, timestamp: 1797300530} with decimals() = 8.
    expect(navFromFeed({ price: 108_362_000n, timestamp: 1_797_300_530n }, 8)).toEqual({
      nav7: 10_836_200n,
      timestamp: 1_797_300_530,
    });
    expect(navFromFeed({ price: 1_083_620n, timestamp: 1n }, 6).nav7).toBe(10_836_200n);
  });

  it("refuses a missing price, another shape or odd decimals", () => {
    expect(() => navFromFeed(null, 8)).toThrow(/no price/);
    expect(() => navFromFeed({ price: 1, timestamp: 1n }, 8)).toThrow(/shape/);
    expect(() => navFromFeed({ price: 0n, timestamp: 1n }, 8)).toThrow(/shape/);
    expect(() => navFromFeed({ price: 1n, timestamp: 1n }, 31)).toThrow(/decimals/);
    expect(() => navFromFeed({ price: 1n, timestamp: 1n }, 1.5)).toThrow(/decimals/);
  });
});
