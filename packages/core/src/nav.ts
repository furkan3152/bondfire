/**
 * USTRY NAV from the RedStone feed on mainnet (DESIGN, "RedStone feed
 * interface"). The feed's spec names an undefined `Sep40PriceData` type, so
 * the result is decoded from the raw map `{ price, timestamp }`. `decimals()`
 * can change through admin calls and is read on every call.
 */
import { xdr } from "@stellar/stellar-sdk";

import { Chain, NETWORKS } from "./chain.ts";
import { addr } from "./scval.ts";

export const MAINNET_REDSTONE_FEED = "CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF";
export const MAINNET_USTRY_SAC = "CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR";
const UNIT = 10_000_000n;

export interface Nav {
  /** USDC per USTRY, 7 decimals. */
  nav7: bigint;
  /** Unix seconds of the feed update. */
  timestamp: number;
}

/** Converts the feed's raw answer to a 7-decimal NAV. */
export function navFromFeed(data: unknown, decimals: number): Nav {
  if (typeof data !== "object" || data === null) throw new Error("RedStone feed returned no price");
  const { price, timestamp } = data as Record<string, unknown>;
  if (typeof price !== "bigint" || typeof timestamp !== "bigint" || price <= 0n) {
    throw new Error("RedStone feed returned an unexpected shape");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) {
    throw new Error(`RedStone feed decimals ${String(decimals)}`);
  }
  return { nav7: (price * UNIT) / 10n ** BigInt(decimals), timestamp: Number(timestamp) };
}

/** Reads the current USTRY NAV from mainnet (read-only simulation). */
export async function readMainnetNav(mainnet = new Chain(NETWORKS.mainnet)): Promise<Nav> {
  const decimals = (await mainnet.read(MAINNET_REDSTONE_FEED, "decimals")) as number;
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), addr(MAINNET_USTRY_SAC)]);
  const data: unknown = await mainnet.read(MAINNET_REDSTONE_FEED, "lastprice", [asset]);
  return navFromFeed(data, decimals);
}
