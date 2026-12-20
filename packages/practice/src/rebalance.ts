/**
 * The practice pool's rebalancer (SPEC 3.7, testnet only). Keeper buys push
 * the pUSTRY price up; before every keeper run (the service's 15-minute loop
 * and each `Run the keeper now`) the rebalancer trades the pool back to the
 * target, which is the USTRY NAV read from mainnet. It trades with its
 * own testnet inventory (play money) and only on the practice pool.
 */
import type { Keypair } from "@stellar/stellar-sdk";
import { Chain, addr, u128, u32 } from "@bondfire/core";

const UNIT = 10_000_000n;

/** Integer square root (floor). */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("negative");
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}

export interface RebalancePlan {
  /** Which token goes into the pool. */
  sell: "usdc" | "ustry";
  amountIn: bigint;
  /** Spot price before, USDC per USTRY with 7 decimals. */
  priceBefore: bigint;
}

/**
 * The trade that moves a constant-product pool from `usdc / ustry` to the
 * target price, or `null` inside the dead band. The input is grossed up
 * for the pool fee so the post-trade price lands on the target.
 */
export function rebalancePlan(
  usdc: bigint,
  ustry: bigint,
  target7: bigint,
  feeBps = 30n,
  deadBandBps = 25n,
): RebalancePlan | null {
  if (usdc <= 0n || ustry <= 0n || target7 <= 0n) throw new Error("empty pool or target");
  const price = (usdc * UNIT) / ustry;
  const gap = price > target7 ? price - target7 : target7 - price;
  if (gap * 10_000n <= target7 * deadBandBps) return null;
  const k = usdc * ustry;
  if (price < target7) {
    // pUSTRY is cheap: put USDC in until usdc' = sqrt(k * t).
    const usdcAfter = isqrt((k * target7) / UNIT);
    return {
      sell: "usdc",
      amountIn: ((usdcAfter - usdc) * 10_000n) / (10_000n - feeBps),
      priceBefore: price,
    };
  }
  // pUSTRY is dear: put pUSTRY in until ustry' = sqrt(k / t).
  const ustryAfter = isqrt((k * UNIT) / target7);
  return {
    sell: "ustry",
    amountIn: ((ustryAfter - ustry) * 10_000n) / (10_000n - feeBps),
    priceBefore: price,
  };
}

export interface PoolRef {
  pool: string;
  usdc: string;
  ustry: string;
  usdcIdx: number;
  ustryIdx: number;
}

export interface RebalanceResult {
  priceBefore: bigint;
  priceAfter: bigint;
  target: bigint;
  hash: string | null;
}

/** Reads the pool, trades once if outside the band, and reports the prices. */
export async function rebalance(
  chain: Chain,
  pool: PoolRef,
  trader: Keypair,
  target7: bigint,
): Promise<RebalanceResult> {
  const price = async () => {
    const r = (await chain.read(pool.pool, "get_reserves")) as bigint[];
    return { usdc: r[pool.usdcIdx] ?? 0n, ustry: r[pool.ustryIdx] ?? 0n };
  };
  const before = await price();
  const plan = rebalancePlan(before.usdc, before.ustry, target7);
  const priceBefore = (before.usdc * UNIT) / before.ustry;
  if (plan === null) return { priceBefore, priceAfter: priceBefore, target: target7, hash: null };

  const [inIdx, outIdx, inToken] =
    plan.sell === "usdc"
      ? [pool.usdcIdx, pool.ustryIdx, pool.usdc]
      : [pool.ustryIdx, pool.usdcIdx, pool.ustry];
  const held = (await chain.read(inToken, "balance", [addr(trader.publicKey())])) as bigint;
  const amountIn = plan.amountIn < held ? plan.amountIn : held;
  if (amountIn <= 0n) throw new Error("the rebalancer holds none of the token it needs");
  const quote = (await chain.read(pool.pool, "estimate_swap", [
    u32(inIdx),
    u32(outIdx),
    u128(amountIn),
  ])) as bigint;
  const result = await chain.invoke(trader, pool.pool, "swap", [
    addr(trader.publicKey()),
    u32(inIdx),
    u32(outIdx),
    u128(amountIn),
    u128((quote * 99n) / 100n),
  ]);
  const after = await price();
  return {
    priceBefore,
    priceAfter: (after.usdc * UNIT) / after.ustry,
    target: target7,
    hash: result.hash,
  };
}
