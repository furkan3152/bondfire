/**
 * What the keeper reads from chain for one run (SPEC 3.7, steps 1-3). All
 * reads are simulations or RPC queries; nothing here signs.
 */
import { createHash } from "node:crypto";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { Chain, addr, minOutFloor, toHex, u128, u32 } from "@bondfire/core";
import { decodeKeeperInfo, periodTotal, type Plan } from "@bondfire/core/entry";

import {
  allowanceSince,
  fuelSince,
  remainingAt,
  waitingSeconds,
  type Spending,
  type Transfer,
} from "./clock.ts";
import { DEADLINE, UNIT } from "./constants.ts";
import {
  dueBuy,
  judgedAt,
  leastBuy,
  markedAmount,
  regularSince,
  type BuyKind,
  type BuyStats,
  type Due,
} from "./due.ts";

/** Lower bound of a ledger's close interval, for converting a time span into ledgers. */
const MIN_LEDGER_SECONDS = 5;
/**
 * Ledgers per getEvents request. One request scans at most 10,000 (measured
 * on the testnet RPC, 15 Dec); half that keeps each request well inside the
 * server's processing limit.
 */
const EVENT_WINDOW = 5_000;

export interface NetworkConfig {
  network: "testnet" | "mainnet";
  factory: string;
  spendingLimit: string;
  swapGuard: string;
  pool: string;
  /** sha256 of the pool wasm(s) the keeper trusts (threat row 14). */
  poolWasmHashes: string[];
  usdc: string;
  ustry: string;
  usdcIdx: number;
  ustryIdx: number;
  /** sha256 of the published agent public key, hex (decision 13). */
  agentKeyHash: string;
}

/** The vault's `keeper()`, with the chain's names. */
export interface KeeperInfo extends Plan {
  buy_rule: number;
  pay_rule: number;
  agent_key_hash: Uint8Array;
  max_price: bigint;
  valid_until: number;
}

export type Ineligible =
  | "no_keeper"
  | "other_agent"
  | "expired"
  | "not_yet_valid"
  | "camp_mismatch"
  | "bought_this_period"
  | "history_unclear"
  | "below_min_buy";

/** The fields of the vault's `config()` that a keeper buy depends on. */
interface VaultContracts {
  spending_limit: string;
  swap_guard: string;
  pool: string;
  usdc: string;
  ustry: string;
  usdc_idx: number;
  ustry_idx: number;
}

/** The swap guard's `rule()` for a pass's buy rule. */
interface GuardRule {
  pool: string;
  usdc: string;
  usdc_idx: number;
  ustry_idx: number;
  per_buy_max: bigint;
  max_price: bigint;
  not_before: number;
}

export interface CampState {
  camp: string;
  ledger: number;
  keeper: KeeperInfo;
  /** The first ledger the guard lets this pass buy; 0 when it never waited. */
  notBefore: number;
  fuel: bigint;
  /** What the plan still lets the keeper spend in this window. */
  remaining: bigint;
  /** The buy that is due now, and the most it may spend. */
  kind: BuyKind;
  cap: bigint;
  buys: number;
  lastBuyLedger: number;
  windowLedgersLeft: number;
}

/**
 * Reads of different camps that may be in flight at once. A run over the
 * testnet factory's 484 camps took about 435 s one read at a time and its
 * read phase took 31 s with eight (21 Dec 2026).
 */
export const READS_AT_ONCE = 8;

/** `task` for every item, at most `limit` at once; the results keep the items' order. */
export async function mapAtOnce<A, B>(
  items: readonly A[],
  limit: number,
  task: (item: A) => Promise<B>,
): Promise<B[]> {
  const results: B[] = [];
  const rest = items.entries();
  const worker = async () => {
    for (const [i, item] of rest) results[i] = await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The camps already read, by factory and index. The factory never changes or removes one. */
const knownCamps = new WeakMap<Chain, Map<string, string>>();

/**
 * Every camp of the factory, in its order. Anyone can add camps, so only new
 * ones are read, and one that cannot be read is left out of this run and
 * told to `onError`; the next run reads it again.
 */
export async function listCamps(
  chain: Chain,
  cfg: Pick<NetworkConfig, "factory">,
  onError: (index: number, error: unknown) => void,
): Promise<string[]> {
  const count = Number(await chain.read(cfg.factory, "vault_count"));
  const known = knownCamps.get(chain) ?? new Map<string, string>();
  knownCamps.set(chain, known);
  const indexes = Array.from({ length: count }, (_, i) => i);
  const camps = await mapAtOnce(indexes, READS_AT_ONCE, async (i) => {
    const key = `${cfg.factory} ${String(i)}`;
    const seen = known.get(key);
    if (seen !== undefined) return [seen];
    try {
      const camp = (await chain.read(cfg.factory, "vault_at", [u32(i)])) as string;
      known.set(key, camp);
      return [camp];
    } catch (error) {
      onError(i, error);
      return [];
    }
  });
  return camps.flat();
}

export async function latestLedger(chain: Chain): Promise<number> {
  return (await chain.rpc.getLatestLedger()).sequence;
}

/** Steps 1 and the cap: eligibility, the buy that is due, fuel, allowance. */
export async function readCamp(
  chain: Chain,
  cfg: NetworkConfig,
  camp: string,
  ledger: number,
): Promise<CampState | { camp: string; skip: Ineligible }> {
  const keeper = (await chain.read(camp, "keeper")) as KeeperInfo | null | undefined;
  if (!keeper) return { camp, skip: "no_keeper" };
  try {
    decodeKeeperInfo(keeper);
  } catch {
    // Not a pass of this vault (an older vault, or any other contract).
    return { camp, skip: "camp_mismatch" };
  }
  if (toHex(keeper.agent_key_hash) !== cfg.agentKeyHash) return { camp, skip: "other_agent" };
  if (keeper.valid_until <= ledger) return { camp, skip: "expired" };
  const rule = (await chain.read(cfg.swapGuard, "rule", [
    addr(camp),
    u32(keeper.buy_rule),
  ])) as GuardRule | null;
  if (!rule || rule.not_before > ledger) return { camp, skip: "not_yet_valid" };
  if (!(await matchesDeployment(chain, cfg, camp, keeper, rule))) {
    return { camp, skip: "camp_mismatch" };
  }

  const { due, spending, stats, remaining } = await readDue(chain, cfg, camp, keeper, ledger);
  if (spending.limit !== periodTotal(keeper) || spending.periodLedgers !== keeper.period) {
    return { camp, skip: "camp_mismatch" };
  }
  if ("none" in due) return { camp, skip: due.none };
  const fuel = (await chain.read(cfg.usdc, "balance", [addr(camp)])) as bigint;
  const most = [fuel, remaining, due.most].reduce((a, b) => (a < b ? a : b));
  if (most < leastBuy(due.kind)) return { camp, skip: "below_min_buy" };
  const oldest = spending.history[0]?.ledger;
  return {
    camp,
    ledger,
    keeper,
    notBefore: rule.not_before,
    fuel,
    remaining,
    kind: due.kind,
    cap: markedAmount(due.kind, most),
    buys: stats.buys,
    lastBuyLedger: stats.last_buy_ledger,
    windowLedgersLeft:
      oldest === undefined ? 0 : Math.max(0, oldest + spending.periodLedgers - ledger),
  };
}

/**
 * The camp's buys as the chain holds them, and which buy they leave due. No
 * answer from a ledger before `since` is used ({@link Chain.read}).
 */
export async function readDue(
  chain: Chain,
  cfg: Pick<NetworkConfig, "spendingLimit" | "swapGuard">,
  camp: string,
  keeper: Pick<KeeperInfo, "pay_rule" | "amount" | "buys" | "period">,
  ledger: number,
  since = 0,
): Promise<{ due: Due; spending: Spending; stats: BuyStats; remaining: bigint }> {
  const spending = await readSpending(chain, cfg, camp, keeper.pay_rule, since);
  const stats = (await chain.read(
    cfg.swapGuard,
    "stats",
    [addr(camp)],
    undefined,
    since,
  )) as BuyStats;
  return {
    due: dueBuy(spending, keeper, stats, ledger),
    spending,
    stats,
    remaining: remainingAt(spending, judgedAt(spending, ledger)),
  };
}

/**
 * Whether the camp is one this deployment made and it, its pass and the swap
 * guard name the contracts and terms of the deployment record. Any contract
 * can answer `keeper()` and `config()` as it likes, so the factory's own
 * list (`is_vault`) is asked first.
 */
async function matchesDeployment(
  chain: Chain,
  cfg: NetworkConfig,
  camp: string,
  keeper: KeeperInfo,
  rule: GuardRule,
): Promise<boolean> {
  if ((await chain.read(cfg.factory, "is_vault", [addr(camp)])) !== true) return false;
  const config = (await chain.read(camp, "config")) as VaultContracts;
  return (
    config.spending_limit === cfg.spendingLimit &&
    config.swap_guard === cfg.swapGuard &&
    config.pool === cfg.pool &&
    config.usdc === cfg.usdc &&
    config.ustry === cfg.ustry &&
    config.usdc_idx === cfg.usdcIdx &&
    config.ustry_idx === cfg.ustryIdx &&
    rule.pool === cfg.pool &&
    rule.usdc === cfg.usdc &&
    rule.usdc_idx === cfg.usdcIdx &&
    rule.ustry_idx === cfg.ustryIdx &&
    rule.per_buy_max === keeper.amount &&
    rule.max_price === keeper.max_price
  );
}

export async function readSpending(
  chain: Chain,
  cfg: Pick<NetworkConfig, "spendingLimit">,
  camp: string,
  payRule: number,
  since = 0,
): Promise<Spending> {
  const data = (await chain.read(
    cfg.spendingLimit,
    "get_spending_limit_data",
    [u32(payRule), addr(camp)],
    undefined,
    since,
  )) as {
    spending_limit: bigint;
    period_ledgers: number;
    spending_history: { amount: bigint; ledger_sequence: number }[];
  };
  return {
    limit: data.spending_limit,
    periodLedgers: data.period_ledgers,
    history: data.spending_history.map((e) => ({ amount: e.amount, ledger: e.ledger_sequence })),
  };
}

/** Close times by ledger, from RPC; `null` outside retention. */
export class LedgerClock {
  private readonly cache = new Map<number, number | null>();
  constructor(private readonly chain: Chain) {}

  async load(ledgers: (number | null)[]): Promise<void> {
    for (const l of ledgers) {
      if (l === null || l <= 0 || this.cache.has(l)) continue;
      try {
        const page = await this.chain.rpc.getLedgers({ startLedger: l, pagination: { limit: 1 } });
        const found = page.ledgers[0];
        this.cache.set(l, found?.sequence === l ? Number(found.ledgerCloseTime) : null);
      } catch {
        // Outside retention: unknown, which the clock treats as old.
        this.cache.set(l, null);
      }
    }
  }

  get(ledger: number): number | null {
    return this.cache.get(ledger) ?? null;
  }
}

/** USDC transfers into the camp after `afterLedger`, oldest first. */
export async function transfersIn(
  chain: Chain,
  cfg: NetworkConfig,
  camp: string,
  afterLedger: number,
): Promise<Transfer[]> {
  const health = await chain.rpc.getHealth();
  // Fuel older than DEADLINE is bought by the rule anyway, so the clock never
  // needs to look further back; a shorter scan also stays within RPC limits.
  const lookback = Math.ceil((DEADLINE * 1.1) / MIN_LEDGER_SECONDS);
  const startLedger = Math.max(
    afterLedger + 1,
    health.oldestLedger,
    health.latestLedger - lookback,
  );
  // SAC transfers have exactly four topics: transfer, from, to, asset.
  const topics = [
    [xdr.ScVal.scvSymbol("transfer").toXdr("base64"), "*", addr(camp).toXdr("base64"), "*"],
  ];
  const filters = [{ type: "contract" as const, contractIds: [cfg.usdc], topics }];
  const seen = new Set<string>();
  const out: Transfer[] = [];
  const take = (events: { id: string; ledger: number; value: xdr.ScVal }[]) => {
    for (const ev of events) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      const value: unknown = scValToNative(ev.value);
      // A SAC transfer carries the amount, or a map with it for muxed destinations.
      const amount =
        typeof value === "bigint"
          ? value
          : typeof value === "object" &&
              value !== null &&
              typeof (value as { amount?: unknown }).amount === "bigint"
            ? (value as { amount: bigint }).amount
            : 0n;
      if (amount > 0n) out.push({ amount, ledger: ev.ledger });
    }
  };
  // One request scans at most EVENT_WINDOW ledgers, so the range is walked in
  // explicit windows (endLedger is exclusive).
  for (let start = startLedger; start <= health.latestLedger; start += EVENT_WINDOW) {
    const endLedger = Math.min(start + EVENT_WINDOW, health.latestLedger + 1);
    // A request the server refuses as too heavy (-32001) is retried by `Chain`.
    let page = await chain.rpc.getEvents({ filters, startLedger: start, endLedger, limit: 100 });
    take(page.events);
    while (page.events.length === 100) {
      const cursor = page.cursor;
      page = await chain.rpc.getEvents({ filters, cursor, limit: 100 });
      take(page.events.filter((e) => e.ledger < endLedger));
      if (page.events.some((e) => e.ledger >= endLedger)) break;
    }
  }
  out.sort((x, y) => x.ledger - y.ledger);
  return out;
}

/**
 * Step 3: seconds the camp's regular buy has been waiting, from chain data
 * only: since the USDC was there, the plan had room, the earlier regular
 * buys left some of the amount and the pass was open.
 */
export async function campWaiting(
  chain: Chain,
  cfg: NetworkConfig,
  state: CampState,
  clock: LedgerClock,
): Promise<number> {
  const spending = await readSpending(chain, cfg, state.camp, state.keeper.pay_rule);
  const starts = [
    allowanceSince(spending, state.ledger),
    regularSince(spending, state.keeper.amount, state.ledger),
    state.notBefore > 0 ? state.notBefore : null,
  ].filter((l) => l !== null);
  const tAllow = starts.length === 0 ? null : Math.max(...starts);
  const arrivals = await transfersIn(chain, cfg, state.camp, state.lastBuyLedger);
  const tFuel = fuelSince(state.fuel, state.lastBuyLedger, arrivals);
  await clock.load([tAllow, tFuel, state.ledger]);
  const now = clock.get(state.ledger);
  if (now === null) throw new Error("no close time for the current ledger");
  return waitingSeconds(now, tFuel, tAllow, (l) => clock.get(l));
}

export interface Quote {
  amount: bigint;
  out: bigint;
  /** USDC per USTRY, 7 decimals. */
  price: bigint;
  guardFloor: bigint;
}

export async function quote(
  chain: Chain,
  cfg: Pick<NetworkConfig, "pool" | "usdcIdx" | "ustryIdx">,
  amount: bigint,
  maxPrice: bigint,
): Promise<Quote> {
  const out = (await chain.read(cfg.pool, "estimate_swap", [
    u32(cfg.usdcIdx),
    u32(cfg.ustryIdx),
    u128(amount),
  ])) as bigint;
  return {
    amount,
    out,
    price: out > 0n ? (amount * UNIT) / out : 0n,
    guardFloor: minOutFloor(amount, maxPrice),
  };
}

export type PoolProblem = "pool_wasm_changed" | "pool_swap_killed";

/** Step 2's pool checks; `null` when the pool may be used. */
export async function poolProblem(chain: Chain, cfg: NetworkConfig): Promise<PoolProblem | null> {
  const wasm = await chain.rpc.getContractWasmByContractId(cfg.pool);
  const sum = createHash("sha256").update(wasm).digest("hex");
  if (!cfg.poolWasmHashes.includes(sum)) return "pool_wasm_changed";
  if ((await chain.read(cfg.pool, "get_is_killed_swap")) === true) return "pool_swap_killed";
  return null;
}

export async function reserves(chain: Chain, cfg: NetworkConfig): Promise<bigint[]> {
  return (await chain.read(cfg.pool, "get_reserves")) as bigint[];
}
