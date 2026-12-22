/**
 * The service's keeper loop: a rebalance from above runs before every camp's turn and one from either side after the run,
 * inside the same queued task (one buy pushes the shallow practice pool over
 * the next camp's ceiling), a failed rebalance still lets the turn run, and
 * a rebalance that ended FAILED is tried once more, runs never overlap, and
 * the report of the last finished run stays visible during the next. The rebalance and the keeper run are test doubles;
 * both are tested for real in their own packages.
 */
import { TransactionFailedError } from "@bondfire/core/entry";
import { describe, expect, it } from "vitest";

import { keeperLoop, type KeeperLoopDeps } from "../src/loop.ts";

function setup(over: Partial<KeeperLoopDeps> = {}) {
  const order: string[] = [];
  const errors: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>) => {
    order.push("queued");
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
  let t = 1_000;
  let price = 0;
  const loop = keeperLoop({
    // Each buy moves the pool; the rebalance trades only when it has moved.
    rebalance: (from) => {
      order.push(`rebalance from ${from}`);
      const moved = price > 0;
      price = 0;
      return Promise.resolve({ hash: moved ? "ab".repeat(32) : null });
    },
    runKeeper: async (campLock) => {
      const outcomes = [];
      for (const [camp, kind] of [
        ["a", "regular"],
        ["b", "dip"],
      ] as const) {
        outcomes.push(
          await campLock(() => {
            // The camp's turn sees the pool as the rebalance left it.
            order.push(`${camp} at ${String(price)}`);
            price++;
            return Promise.resolve({ result: "bought", kind });
          }),
        );
      }
      return [...outcomes, { result: "skipped", reason: "no_keeper" }, { result: "waited" }];
    },
    serial,
    onError: (step) => errors.push(step),
    now: () => (t += 10),
    ...over,
  });
  return { loop, order, errors };
}

describe("keeperLoop", () => {
  it("rebalances before every camp turn, in the same queued task", async () => {
    const { loop, order } = setup();
    expect(loop.last()).toEqual({ finished: null, running: null });
    expect(await loop.tick()).toBe(true);
    expect(order).toEqual([
      "queued",
      "rebalance from above",
      "a at 0",
      "queued",
      "rebalance from above",
      "b at 0",
      "queued",
      "rebalance from either",
    ]);
    expect(loop.last().running).toBeNull();
    expect(loop.last().finished).toEqual({
      startedAt: 1_010,
      finishedAt: 1_020,
      rebalances: 2,
      rebalanceFailures: 0,
      bought: 2,
      boughtBy: { regular: 1, dip: 1 },
      waited: 1,
      skipped: { no_keeper: 1 },
      failed: false,
    });
  });

  it("runs the turns alone where nothing rebalances the pool (mainnet)", async () => {
    const { loop, order } = setup({ rebalance: null });
    await loop.tick();
    expect(order).toEqual(["queued", "a at 0", "queued", "b at 1"]);
    expect(loop.last().finished).toMatchObject({ rebalances: 0, bought: 2 });
  });

  it("reports why each camp was skipped", async () => {
    const reasons = ["price_above_nav", "nav_stale", "price_above_nav", "already_bought"];
    const { loop } = setup({
      runKeeper: () => Promise.resolve(reasons.map((reason) => ({ result: "skipped", reason }))),
    });
    await loop.tick();
    expect(loop.last().finished).toMatchObject({
      bought: 0,
      skipped: { price_above_nav: 2, nav_stale: 1, already_bought: 1 },
    });
  });

  it("still runs the turn when the rebalance fails, and says so", async () => {
    const { loop, order, errors } = setup({
      rebalance: () => Promise.reject(new Error("transaction ended FAILED")),
    });
    await loop.tick();
    expect(order).toEqual(["queued", "a at 0", "queued", "b at 1", "queued"]);
    expect(errors).toEqual(["rebalance", "rebalance", "rebalance"]);
    expect(loop.last().finished).toMatchObject({
      rebalances: 0,
      rebalanceFailures: 3,
      bought: 2,
    });
  });

  it("tries a rebalance that ended FAILED once more before the turn", async () => {
    let attempts = 0;
    const { loop, order, errors } = setup({
      rebalance: () => {
        attempts++;
        order.push(`rebalance ${String(attempts)}`);
        return attempts % 2 === 1
          ? Promise.reject(new TransactionFailedError("cd".repeat(32)))
          : Promise.resolve({ hash: "ab".repeat(32) });
      },
    });
    await loop.tick();
    expect(order).toEqual([
      "queued",
      "rebalance 1",
      "rebalance 2",
      "a at 0",
      "queued",
      "rebalance 3",
      "rebalance 4",
      "b at 1",
      "queued",
      "rebalance 5",
      "rebalance 6",
    ]);
    expect(errors).toEqual([]);
    expect(loop.last().finished).toMatchObject({ rebalances: 3, rebalanceFailures: 3 });
  });

  it("tries a FAILED rebalance only once more, then alerts and runs the turn", async () => {
    let attempts = 0;
    const { loop, order, errors } = setup({
      rebalance: () => {
        attempts++;
        return Promise.reject(new TransactionFailedError("cd".repeat(32)));
      },
    });
    await loop.tick();
    expect(attempts).toBe(6);
    expect(order).toEqual(["queued", "a at 0", "queued", "b at 1", "queued"]);
    expect(errors).toEqual(["rebalance", "rebalance", "rebalance"]);
  });

  it("ends a dip after the run also when no camp was served or the run failed", async () => {
    const runs: KeeperLoopDeps["runKeeper"][] = [
      () => Promise.resolve([{ result: "skipped", reason: "no_keeper" }]),
      () => Promise.reject(new Error("rpc")),
    ];
    for (const runKeeper of runs) {
      const { loop, order } = setup({ runKeeper });
      await loop.tick();
      expect(order).toEqual(["queued", "rebalance from either"]);
    }
  });

  it("reports a failed keeper run and recovers on the next tick", async () => {
    let calls = 0;
    const { loop, errors } = setup({
      runKeeper: () =>
        ++calls === 1 ? Promise.reject(new Error("rpc")) : Promise.resolve([{ result: "bought" }]),
    });
    await loop.tick();
    expect(errors).toEqual(["keeper"]);
    expect(loop.last().finished?.failed).toBe(true);
    expect(await loop.tick()).toBe(true);
    expect(loop.last().finished).toMatchObject({ failed: false, bought: 1 });
  });

  it("skips a tick while the previous run is still going", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const { loop } = setup({
      runKeeper: async () => {
        await held;
        return [];
      },
    });
    const first = loop.tick();
    expect(await loop.tick()).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(await loop.tick()).toBe(true);
  });

  it("keeps the last finished report beside the run in progress", async () => {
    let release: () => void = () => undefined;
    let calls = 0;
    const { loop } = setup({
      runKeeper: async () => {
        if (++calls === 2) await new Promise<void>((r) => (release = r));
        return [{ result: "bought" }];
      },
    });
    await loop.tick();
    const second = loop.tick();
    expect(loop.last().finished).toMatchObject({ bought: 1 });
    expect(loop.last().running).toMatchObject({ bought: 0, finishedAt: null });
    release();
    await second;
    expect(loop.last().running).toBeNull();
  });
});
