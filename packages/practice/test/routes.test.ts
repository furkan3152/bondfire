/**
 * The keeper routes' shared path (`Buy by rule now`, SPEC 5.4 step 4):
 * `is_vault`, the per-IP limit, the one serial queue and the reply shape
 * the web app reads. The chain and the keeper run are test doubles here;
 * the keeper's rule path itself is tested in packages/keeper.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { API_LIMIT, createApp } from "../src/http.ts";
import {
  MAX_WAITING_JOBS,
  deployedCommit,
  keeperRoutes,
  keeperRun,
  modeOptions,
  type KeeperMode,
} from "../src/routes.ts";

const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const CAMP = contract(1);
const STRANGER = contract(2);
/** A camp whose latest record is not a model `wait`. */
const NO_WAIT = contract(3);

function setup() {
  const app = createApp({ logger: false });
  const runs: { camp: string; mode: KeeperMode }[] = [];
  const order: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let release: () => void = () => undefined;
  let hold = false;
  const waited = new Set([CAMP]);
  keeperRoutes(app, {
    knownCamp: (camp) => Promise.resolve(camp === CAMP || camp === NO_WAIT),
    modelWaited: (camp) => waited.has(camp),
    serial: <T>(task: () => Promise<T>) => {
      const next = queue.then(task, task);
      queue = next.catch(() => undefined);
      return next;
    },
    run: async (camp, mode) => {
      runs.push({ camp, mode });
      order.push(`start ${mode}`);
      if (hold) await new Promise<void>((r) => (release = r));
      order.push(`end ${mode}`);
      return {
        rebalanced: null,
        outcomes: [{ camp, result: "waited" }],
        model: mode === "rule" ? "fixed rule" : "available",
      };
    },
    health: () => ({ ok: true, network: "testnet" }),
    nextRunAt: () => 1_797_766_161_000,
  });
  return {
    app,
    runs,
    order,
    holdNext: () => (hold = true),
    releaseHeld: () => {
      hold = false;
      release();
    },
  };
}

let s = setup();
afterEach(async () => {
  await s.app.close();
  s = setup();
});

const post = (route: string, camp: unknown, ip = "198.51.100.10") =>
  s.app.inject({
    method: "POST",
    url: `/api/practice/${route}`,
    headers: { "x-forwarded-for": ip },
    payload: { camp },
  });

describe("POST /api/practice/buy-by-rule", () => {
  it("runs the keeper for the camp in rule mode and replies { outcomes } like run-keeper", async () => {
    const rule = await post("buy-by-rule", CAMP);
    const keeper = await post("run-keeper", CAMP);
    expect(rule.statusCode).toBe(200);
    expect(s.runs).toEqual([
      { camp: CAMP, mode: "rule" },
      { camp: CAMP, mode: "keeper" },
    ]);
    const a = rule.json<{ outcomes: unknown }>();
    const b = keeper.json<{ outcomes: unknown }>();
    expect(Array.isArray(a.outcomes)).toBe(true);
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
    expect(a).toMatchObject({ model: "fixed rule", outcomes: [{ camp: CAMP }] });
  });

  it("refuses a malformed address and a contract the factory did not make, without running", async () => {
    for (const route of ["buy-by-rule", "run-keeper"]) {
      expect((await post(route, "GABC")).statusCode).toBe(400);
      // The right shape with a bad checksum.
      expect((await post(route, `C${"A".repeat(55)}`)).statusCode).toBe(400);
      expect((await post(route, undefined)).statusCode).toBe(400);
      const stranger = await post(route, STRANGER);
      expect(stranger.statusCode).toBe(404);
      expect(stranger.json()).toEqual({ error: "not_a_camp" });
    }
    expect(s.runs).toEqual([]);
  });

  it("is refused unless the camp's latest record is the model choosing to wait", async () => {
    const refused = await post("buy-by-rule", NO_WAIT);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: "no_model_wait" });
    expect(s.runs).toEqual([]);
    // run-keeper has no such precondition.
    expect((await post("run-keeper", NO_WAIT)).statusCode).toBe(200);
    expect(s.runs).toEqual([{ camp: NO_WAIT, mode: "keeper" }]);
  });

  it(`answers 503 busy while ${String(MAX_WAITING_JOBS)} jobs wait, and frees the slots after`, async () => {
    s.holdNext();
    const held = Array.from({ length: MAX_WAITING_JOBS }, (_, i) =>
      post("run-keeper", CAMP, `198.51.100.${String(20 + i)}`),
    );
    await new Promise((r) => setTimeout(r, 20));
    const busy = await post("buy-by-rule", CAMP, "198.51.100.30");
    expect(busy.statusCode).toBe(503);
    expect(busy.json()).toEqual({ error: "busy" });
    s.releaseHeld();
    await Promise.all(held);
    expect((await post("buy-by-rule", CAMP, "198.51.100.31")).statusCode).toBe(200);
  });

  it("waits in the same queue as run-keeper", async () => {
    s.holdNext();
    const first = post("run-keeper", CAMP, "198.51.100.11");
    await new Promise((r) => setTimeout(r, 20));
    const second = post("buy-by-rule", CAMP, "198.51.100.12");
    await new Promise((r) => setTimeout(r, 20));
    expect(s.order).toEqual(["start keeper"]);
    s.releaseHeld();
    await Promise.all([first, second]);
    expect(s.order).toEqual(["start keeper", "end keeper", "start rule", "end rule"]);
  });

  it("is under the per-IP limit of the /api/ routes", async () => {
    for (let i = 0; i < API_LIMIT; i++)
      expect((await post("buy-by-rule", CAMP, "198.51.100.13")).statusCode).toBe(200);
    expect((await post("buy-by-rule", CAMP, "198.51.100.13")).statusCode).toBe(429);
    expect(s.runs).toHaveLength(API_LIMIT);
  });
});

describe("GET /healthz", () => {
  it("adds nextRunAt (Unix ms) and buyByRule: true to the service's fields", async () => {
    const res = await s.app.inject({ method: "GET", url: "/healthz" });
    expect(res.json()).toEqual({
      ok: true,
      network: "testnet",
      nextRunAt: 1_797_766_161_000,
      buyByRule: true,
    });
  });
});

describe("deployedCommit", () => {
  it("reports Render's commit only when it is a full git hash", () => {
    const sha = "12b0333".padEnd(40, "a");
    expect(deployedCommit({ RENDER_GIT_COMMIT: sha })).toBe(sha);
    expect(deployedCommit({ RENDER_GIT_COMMIT: ` ${sha.toUpperCase()}\n` })).toBe(sha);
    expect(deployedCommit({})).toBeNull();
    expect(deployedCommit({ RENDER_GIT_COMMIT: "12b0333" })).toBeNull();
    expect(deployedCommit({ RENDER_GIT_COMMIT: `${sha}; rm -rf` })).toBeNull();
  });
});

describe("server wiring of the two modes (keeperRun, modeOptions)", () => {
  it("rule mode gives the keeper no model client and ruleNow; keeper mode passes the client", () => {
    const client = { name: "client" };
    expect(modeOptions("rule", client)).toEqual({ anthropic: null, ruleNow: true });
    expect(modeOptions("keeper", client)).toEqual({ anthropic: client });
    expect(modeOptions("keeper", null)).toEqual({ anthropic: null });
  });

  it("rebalances, runs the keeper with the mode's options and builds the reply", async () => {
    const calls: string[] = [];
    const run = keeperRun({
      rebalance: () => {
        calls.push("rebalance");
        return Promise.resolve({ moved: 1n });
      },
      runKeeper: (o: { camp: string; mode: KeeperMode }) => {
        calls.push(`keeper ${o.mode}`);
        return Promise.resolve([{ camp: o.camp, result: "bought" }]);
      },
      options: (camp, mode) => ({ camp, mode }),
      modelAvailable: () => true,
    });
    expect(await run(CAMP, "rule")).toEqual({
      rebalanced: { moved: 1n },
      outcomes: [{ camp: CAMP, result: "bought" }],
      model: "fixed rule",
    });
    expect((await run(CAMP, "keeper")).model).toBe("available");
    expect(calls).toEqual(["rebalance", "keeper rule", "rebalance", "keeper keeper"]);
  });
});
