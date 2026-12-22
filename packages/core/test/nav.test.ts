import { readFileSync } from "node:fs";
import { Asset, Networks, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import type { Chain } from "../src/chain.ts";
import { XLM_PRICE_MAX_AGE } from "../src/entry/price.ts";
import { MAINNET_REDSTONE_FEED, MAINNET_XLM_SAC, navFromFeed, readMainnetXlm } from "../src/nav.ts";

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

describe("the second XLM price", () => {
  it("is the pinned feed's price of the native asset", async () => {
    const inputs = JSON.parse(
      readFileSync(new URL("../../../config/mainnet-inputs.json", import.meta.url), "utf8"),
    ) as { xlmPrice: { feed: string; asset: string; maxAgeSeconds: number } };
    expect(inputs.xlmPrice).toEqual({
      feed: MAINNET_REDSTONE_FEED,
      asset: MAINNET_XLM_SAC,
      maxAgeSeconds: XLM_PRICE_MAX_AGE,
    });
    expect(Asset.native().contractId(Networks.PUBLIC)).toBe(MAINNET_XLM_SAC);
    const asked: unknown[] = [];
    const chain = {
      read: (contract: string, method: string, args: xdr.ScVal[] = []) => {
        asked.push([contract, method, ...args.map((a) => scValToNative(a) as unknown)]);
        // The mainnet answers of 22 Dec 2026, 06:41 UTC.
        return Promise.resolve(
          method === "decimals" ? 8 : { price: 11_027_892n, timestamp: 1_797_921_300n },
        );
      },
    };
    expect(await readMainnetXlm(chain as unknown as Chain)).toEqual({
      nav7: 1_102_789n,
      timestamp: 1_797_921_300,
    });
    expect(asked).toEqual([
      [MAINNET_REDSTONE_FEED, "decimals"],
      [MAINNET_REDSTONE_FEED, "lastprice", ["Stellar", MAINNET_XLM_SAC]],
    ]);
  });
});
