/**
 * The keeper loop of the testnet service (SPEC 3.3 and 3.7), used without
 * the rebalancer by the mainnet service (mainnet.ts): every 15 minutes
 * the keeper runs over every camp of the factory. Before each camp's turn
 * the rebalancer moves a practice pool that is above its target back to it,
 * and after the run it moves the pool back from either side.
 *
 * Why before each turn, not once per run: practice buys only push the pool
 * price up, the practice pool is shallow (one 25 USDC buy moves the price
 * about 2.5%), camp ceilings are set about 3% over the pool price at grant
 * time, and the keeper buys nothing for a camp whose ceiling the pool quote
 * exceeds (`price_above_cap`, which the swap guard also enforces). A single
 * rebalance per run therefore serves one or two fresh camps and then skips
 * the rest (docs/DESIGN.md, "Keeper loop"). Each turn is what
 * `Run the keeper now` does for one camp.
 *
 * Why a pool under its target is left alone until the run is over: that is
 * the dip a camp with dip buying waits for. A rebalance from below before
 * every turn would mean that no keeper ever sees one; no rebalance from
 * below at all would leave the pool cheap for good. So a dip lasts until the
 * end of the next loop run, at most one period and the run itself. The
 * rebalance after the run is made even when no camp was served or the run
 * failed. There is no separate hourly rebalance.
 *
 * A rebalance that ends FAILED on chain changed nothing but the fee, and
 * is tried once more (it re-reads the pool and re-plans). A rebalance that
 * still fails is alerted and the turn runs anyway: the keeper then refuses
 * to buy above the ceiling, as it should. The rebalance and the turn run as
 * one task in the service's serial queue (the fee account's sequence is
 * shared, and nothing may trade between them), so an on-demand request
 * waits for one camp, not the whole run.
 */
import { TransactionFailedError } from "@bondfire/core/entry";
import type { BuyKind } from "@bondfire/keeper";

import type { RebalanceFrom } from "./rebalance.ts";

/** What the last loop run did, for `/healthz`. */
export interface LoopReport {
  /** Unix ms. */
  startedAt: number;
  finishedAt: number | null;
  /** Rebalance transactions that succeeded (none inside the dead band). */
  rebalances: number;
  /** Failed rebalance attempts, including ones that succeeded when tried again. */
  rebalanceFailures: number;
  /** Every buy; `boughtBy` splits them by the plan's rule that made them. */
  bought: number;
  boughtBy: Record<BuyKind, number>;
  waited: number;
  /** Skipped camps by reason, e.g. `{ no_keeper: 12, price_above_cap: 1 }`. */
  skipped: Record<string, number>;
  /** Set when the run itself failed (not one camp). */
  failed: boolean;
}

type Lock = <T>(task: () => Promise<T>) => Promise<T>;

export interface KeeperLoopDeps {
  /**
   * One rebalance from the given side; resolves to the transaction hash or `null` inside the
   * band. Null on mainnet, where nothing rebalances the pool.
   */
  rebalance: ((from: RebalanceFrom) => Promise<{ hash: string | null }>) | null;
  /** One keeper run over every camp, each camp's turn inside `campLock`. */
  runKeeper: (campLock: Lock) => Promise<{ result: string; kind?: BuyKind; reason?: string }[]>;
  serial: Lock;
  onError: (step: "rebalance" | "keeper", error: unknown) => void;
  now?: () => number;
}

/**
 * The loop's tick and its last report. A tick while the previous run is
 * still going does nothing (`false`).
 */
export function keeperLoop(deps: KeeperLoopDeps) {
  const now = deps.now ?? Date.now;
  let running: LoopReport | null = null;
  let finished: LoopReport | null = null;

  /** One rebalance, once more after a failure that proves nothing changed. */
  async function rebalanceOnce(report: LoopReport, from: RebalanceFrom): Promise<void> {
    if (deps.rebalance === null) return;
    for (let attempt = 0; ; attempt++) {
      try {
        if ((await deps.rebalance(from)).hash !== null) report.rebalances++;
        return;
      } catch (error) {
        report.rebalanceFailures++;
        if (attempt === 0 && error instanceof TransactionFailedError) continue;
        deps.onError("rebalance", error);
        return;
      }
    }
  }

  async function run(): Promise<void> {
    const report: LoopReport = {
      startedAt: now(),
      finishedAt: null,
      rebalances: 0,
      rebalanceFailures: 0,
      bought: 0,
      boughtBy: { regular: 0, dip: 0 },
      waited: 0,
      skipped: {},
      failed: false,
    };
    running = report;
    const rebalanceThen: Lock = (task) =>
      deps.serial(async () => {
        await rebalanceOnce(report, "above");
        return task();
      });
    try {
      for (const o of await deps.runKeeper(rebalanceThen)) {
        if (o.result === "bought") {
          report.bought++;
          if (o.kind !== undefined) report.boughtBy[o.kind]++;
        } else if (o.result === "waited") report.waited++;
        else {
          const reason = o.reason ?? "unknown";
          report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
        }
      }
    } catch (error) {
      report.failed = true;
      deps.onError("keeper", error);
    }
    if (deps.rebalance !== null) await deps.serial(() => rebalanceOnce(report, "either"));
    report.finishedAt = now();
    finished = report;
  }

  return {
    async tick(): Promise<boolean> {
      if (running !== null) return false;
      try {
        await run();
      } finally {
        running = null;
      }
      return true;
    },
    /** The last finished run, and the run in progress (its counts so far), if any. */
    last: (): { finished: LoopReport | null; running: LoopReport | null } => ({
      finished,
      running,
    }),
  };
}
