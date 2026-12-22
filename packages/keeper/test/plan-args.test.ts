/** The plans `grant-local` takes from the command line. */
import { MAX_BUYS, PERIOD_DAY, PERIOD_WEEK } from "@bondfire/core/entry";
import { describe, expect, it } from "vitest";

import { UNIT } from "../src/constants.ts";
import { parsePlan } from "../src/plan-args.ts";

describe("parsePlan", () => {
  it("reads the plan, 10 USDC a buy unless said otherwise", () => {
    expect(parsePlan("week", undefined, false)).toEqual({
      amount: 10n * UNIT,
      buys: 1,
      period: PERIOD_WEEK,
    });
    expect(parsePlan("day", "2", true)).toEqual({
      amount: 2n * UNIT,
      buys: MAX_BUYS,
      period: PERIOD_DAY,
    });
  });

  it("refuses a dip plan of 1 USDC a buy, whose dip buy the keeper never makes", () => {
    expect(() => parsePlan("day", "1", true)).toThrow(/over 1 USDC/);
    expect(parsePlan("day", "1", false).amount).toBe(UNIT);
  });

  it("refuses what the vault would refuse", () => {
    expect(() => parsePlan("year", "2", false)).toThrow(/--every/);
    expect(() => parsePlan("day", "0.5", false)).toThrow(/1 to 14\.28/);
    expect(() => parsePlan("day", "8", true)).toThrow(/1 to 7\.14/);
    expect(() => parsePlan("day", "ten", false)).toThrow(/USDC amount/);
  });
});
