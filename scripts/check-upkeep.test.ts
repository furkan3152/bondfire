/** Unit tests of when `scripts/check-upkeep.ts` fails. No network. */
import { describe, expect, it } from "vitest";

import { LEDGERS_PER_DAY } from "../packages/core/src/entry/time.ts";
import { MAX_STATE, MIN_DAYS, upkeepProblems } from "./check-upkeep.ts";

describe("upkeepProblems", () => {
  const latest = 66_145_008;
  const enough = latest + MIN_DAYS * LEDGERS_PER_DAY;
  const entry = (liveUntil: number | null) => [{ label: "code x", liveUntil }];

  it("finds nothing while every entry has 60 days and the state is at most 1.9 GB", () => {
    expect(upkeepProblems(entry(enough), latest, MAX_STATE)).toEqual([]);
  });

  it("names an entry with less than 60 days left, an archived one and a missing one", () => {
    expect(upkeepProblems(entry(enough - 1), latest, 0n)).toEqual(["code x: 59 days left"]);
    expect(upkeepProblems(entry(latest - 1), latest, 0n)).toEqual(["code x: archived"]);
    expect(upkeepProblems(entry(null), latest, 0n)).toEqual(["code x: not found on mainnet"]);
  });

  it("fails when the network's state passes 1.9 GB", () => {
    expect(upkeepProblems(entry(enough), latest, 1_950_000_000n)).toEqual([
      "the network stores 1.95 GB; rent rises above 2.0 GB",
    ]);
  });
});
