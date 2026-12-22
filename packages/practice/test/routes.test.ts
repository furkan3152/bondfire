/**
 * The keeper routes' shared path (`Buy by rule now`, SPEC 5.4 step 4):
 * `is_vault`, the per-IP limit, the one serial queue and the reply shape
 * the web app reads. The chain and the keeper run are test doubles here;
 * the keeper's rule path itself is tested in packages/keeper.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { API_LIMIT, createApp } from "../src/http.ts";
import { TransactionFailedError } from "@bondfire/core/entry";

import {
  DIP_EVERY_MS,
  MAX_WAITING_JOBS,
  ModelBudget,
  ModelWaits,
  deployedCommit,
  keeperRoutes,
  keeperRun,
  modeOptions,
  type KeeperMode,
} from "../src/routes.ts";

const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const CAMP = contract(1);
const IP = "198.51.100.10";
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
  const clock = { now: 1_797_766_000_000 };
  const dip = { traded: true, fails: false };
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
    rebalance: async () => {
      order.push("start rebalance");
      if (hold) await new Promise<void>((r) => (release = r));
      return { target: "11070000" };
    },
    dip: () => {
      order.push("dip");
      if (dip.fails) return Promise.reject(new Error("RPC"));
      return Promise.resolve({ traded: dip.traded, reply: { priceAfter: "10730000" } });
    },
    now: () => clock.now,
    health: () => ({ ok: true, network: "testnet" }),
    nextRunAt: () => 1_797_766_161_000,
  });
  return {
    app,
    runs,
    order,
    clock,
    dip,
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

describe("POST /api/practice/dip and /api/practice/rebalance", () => {
  const pool = (route: "dip" | "rebalance", ip = IP) =>
    s.app.inject({
      method: "POST",
      url: `/api/practice/${route}`,
      headers: { "x-forwarded-for": ip },
    });

  it("makes one dip per five minutes for all visitors, whatever is rebalanced between", async () => {
    const first = await pool("dip");
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ priceAfter: "10730000" });
    expect((await pool("rebalance")).json()).toEqual({ target: "11070000" });
    s.clock.now += 1_000;
    const again = await pool("dip", "198.51.100.77");
    expect(again.statusCode).toBe(429);
    expect(again.json()).toEqual({ error: "dip_wait", nextAt: s.clock.now - 1_000 + DIP_EVERY_MS });
    expect(again.headers["retry-after"]).toBe("299");
    expect(s.order.filter((o) => o === "dip")).toHaveLength(1);
    s.clock.now += DIP_EVERY_MS - 1_000;
    expect((await pool("dip")).statusCode).toBe(200);
  });

  it("makes one dip when several are asked for at once", async () => {
    const codes = (await Promise.all([pool("dip"), pool("dip"), pool("dip")])).map(
      (r) => r.statusCode,
    );
    expect(codes.sort()).toEqual([200, 429, 429]);
    expect(s.order).toEqual(["dip"]);
  });

  it("does not count a dip that failed or traded nothing", async () => {
    s.dip.fails = true;
    expect((await pool("dip")).statusCode).toBe(500);
    s.dip.fails = false;
    s.dip.traded = false;
    expect((await pool("dip")).statusCode).toBe(200);
    expect((await pool("dip")).statusCode).toBe(200);
  });

  it("shares the bound on waiting jobs and the queue with the keeper routes", async () => {
    s.holdNext();
    const held = Array.from({ length: MAX_WAITING_JOBS }, (_, i) =>
      pool("rebalance", `198.51.100.${String(50 + i)}`),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(s.order).toEqual(["start rebalance"]);
    for (const busy of [
      await pool("rebalance", "198.51.100.60"),
      await pool("dip", "198.51.100.61"),
      await post("run-keeper", CAMP, "198.51.100.62"),
    ]) {
      expect(busy.statusCode).toBe(503);
      expect(busy.json()).toEqual({ error: "busy" });
    }
    s.releaseHeld();
    await Promise.all(held);
    // A dip refused as busy did not use up the five minutes.
    expect((await pool("dip", "198.51.100.63")).statusCode).toBe(200);
  });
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

describe("buy-by-rule after a stranger's wait", () => {
  it("asks whether the model's wait came from this client's own run", async () => {
    const app = createApp({ logger: false });
    const askedBy: string[] = [];
    keeperRoutes(app, {
      knownCamp: () => Promise.resolve(true),
      modelWaited: (_camp, ip) => {
        askedBy.push(ip);
        return ip === "198.51.100.40";
      },
      serial: (task) => task(),
      run: () => Promise.resolve({ rebalanced: null, outcomes: [], model: "fixed rule" }),
      rebalance: () => Promise.resolve(null),
      dip: () => Promise.resolve({ traded: false, reply: null }),
      health: () => ({}),
      nextRunAt: () => 0,
    });
    const ask = (ip: string) =>
      app.inject({
        method: "POST",
        url: "/api/practice/buy-by-rule",
        headers: { "x-forwarded-for": ip },
        payload: { camp: CAMP },
      });
    expect((await ask("198.51.100.40")).statusCode).toBe(200);
    expect((await ask("198.51.100.41")).statusCode).toBe(409);
    expect(askedBy).toEqual(["198.51.100.40", "198.51.100.41"]);
    await app.close();
  });
});

describe("ModelWaits (who may answer a model wait)", () => {
  const OWNER = "198.51.100.50";
  const OTHER = "198.51.100.51";
  /** A camp's records as a list of "wait" (model wait) or "buy" (anything else). */
  function camp() {
    const records: ("wait" | "buy")[] = [];
    const waits = new ModelWaits(() => ({
      count: records.length,
      modelWait: records.at(-1) === "wait",
    }));
    const request = (ip: string, mode: KeeperMode, writes: "wait" | "buy" | null) =>
      waits.track(CAMP, mode, ip, () => {
        if (writes !== null) records.push(writes);
        return Promise.resolve();
      });
    return { records, waits, request };
  }

  it("lets only the address whose own request wrote the wait answer it", async () => {
    const c = camp();
    await c.request(OWNER, "keeper", "wait");
    expect(c.waits.allows(CAMP, OWNER)).toBe(true);
    expect(c.waits.allows(CAMP, OTHER)).toBe(false);
  });

  it("does not hand an existing wait to a stranger whose request wrote no record", async () => {
    const c = camp();
    await c.request(OWNER, "keeper", "wait");
    await c.request(OTHER, "keeper", null);
    expect(c.waits.allows(CAMP, OTHER)).toBe(false);
    expect(c.waits.allows(CAMP, OWNER)).toBe(true);
  });

  it("gives nobody a wait the loop wrote, even after a request that wrote nothing", async () => {
    const c = camp();
    c.records.push("wait");
    await c.request(OTHER, "keeper", null);
    expect(c.waits.allows(CAMP, OTHER)).toBe(false);
  });

  it("ends the owner's claim once a later record is the latest", async () => {
    const c = camp();
    await c.request(OWNER, "keeper", "wait");
    c.records.push("wait");
    expect(c.waits.allows(CAMP, OWNER)).toBe(false);
    await c.request(OWNER, "keeper", "wait");
    await c.request(OWNER, "rule", "buy");
    expect(c.waits.allows(CAMP, OWNER)).toBe(false);
  });

  it("records the wait even when the request fails after writing it", async () => {
    const c = camp();
    await expect(
      c.waits.track(CAMP, "keeper", OWNER, () => {
        c.records.push("wait");
        return Promise.reject(new Error("rpc"));
      }),
    ).rejects.toThrow("rpc");
    expect(c.waits.allows(CAMP, OWNER)).toBe(true);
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
    expect(await run(CAMP, "rule", IP)).toEqual({
      rebalanced: { moved: 1n },
      outcomes: [{ camp: CAMP, result: "bought" }],
      model: "fixed rule",
    });
    expect((await run(CAMP, "keeper", IP)).model).toBe("available");
    expect(calls).toEqual(["rebalance", "keeper rule", "rebalance", "keeper keeper"]);
  });

  it("runs the keeper when the rebalance fails, after one more try of a FAILED one", async () => {
    const calls: string[] = [];
    const errors: unknown[] = [];
    let failures = [new TransactionFailedError("aa"), new Error("the rebalancer holds none")];
    const run = keeperRun({
      rebalance: () => {
        calls.push("rebalance");
        const next = failures.shift();
        return next === undefined ? Promise.resolve({ hash: "bb" }) : Promise.reject(next);
      },
      runKeeper: () => {
        calls.push("keeper");
        return Promise.resolve([{ camp: CAMP, result: "bought" }]);
      },
      options: () => ({}),
      modelAvailable: () => false,
      onRebalanceError: (e) => errors.push(e),
    });
    const reply = await run(CAMP, "keeper", IP);
    expect(reply.rebalanced).toBeNull();
    expect(reply.outcomes).toEqual([{ camp: CAMP, result: "bought" }]);
    expect(calls).toEqual(["rebalance", "rebalance", "keeper"]);
    expect(errors).toHaveLength(1);
    // A FAILED rebalance that succeeds when tried again is reported as done.
    failures = [new TransactionFailedError("cc")];
    calls.length = 0;
    expect((await run(CAMP, "keeper", IP)).rebalanced).toEqual({ hash: "bb" });
    expect(calls).toEqual(["rebalance", "rebalance", "keeper"]);
  });

  it("asks for the model with the client's address, so its share is checked", async () => {
    const asked: string[] = [];
    const run = keeperRun({
      rebalance: () => Promise.resolve(null),
      runKeeper: () => Promise.resolve([]),
      options: () => ({}),
      modelAvailable: (ip) => {
        asked.push(ip);
        return ip !== "203.0.113.9";
      },
    });
    expect((await run(CAMP, "keeper", IP)).model).toBe("available");
    expect((await run(CAMP, "keeper", "203.0.113.9")).model).toBe("fixed rule");
    expect(asked).toEqual([IP, "203.0.113.9"]);
  });
});

describe("ModelBudget", () => {
  it("gives each address a share of the day's calls, and the loop the rest", () => {
    const b = new ModelBudget(200);
    expect(b.perIp).toBe(20);
    for (let i = 0; i < 20; i++) {
      expect(b.mayAsk("198.51.100.1")).toBe(true);
      b.record("198.51.100.1");
    }
    expect(b.mayAsk("198.51.100.1")).toBe(false);
    expect(b.mayAsk("198.51.100.2")).toBe(true);
    expect(b.mayAsk(null)).toBe(true);
    expect(b.left()).toBe(180);
  });

  it("stops everyone when the day's calls are spent, and starts again the next UTC day", () => {
    let now = Date.parse("2026-12-21T23:59:00Z");
    const b = new ModelBudget(2, 5, () => now);
    b.record(null);
    b.record("198.51.100.3");
    expect(b.left()).toBe(0);
    expect(b.mayAsk(null)).toBe(false);
    expect(b.mayAsk("198.51.100.4")).toBe(false);
    now = Date.parse("2026-12-22T00:00:01Z");
    expect(b.left()).toBe(2);
    expect(b.mayAsk("198.51.100.3")).toBe(true);
  });
});
