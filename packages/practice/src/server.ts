/**
 * The testnet service (SPEC 3.7, `practice.<domain>`): the practice routes,
 * an in-process keeper loop every 15 minutes and the rebalancer every hour.
 * It holds testnet secrets only and refuses to start on mainnet.
 *
 *   GET  /healthz
 *   POST /api/practice/run-keeper   { camp }   rebalance, then the real keeper for one camp
 *   GET  /api/practice/decision?vault=C...     the keeper's decision without acting
 *   POST /api/practice/rogue        { camp }   the five rogue-keeper requests
 *   POST /api/practice/rebalance              move the practice pool back to NAV
 *
 * Environment: AGENT_SECRET, FEE_PAYER_SECRET, REBALANCER_SECRET, optional
 * ANTHROPIC_API_KEY, LOG_DIR, PORT, DAILY_MODEL_CALLS, STATIC_DIR.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import Fastify from "fastify";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, NETWORKS, addr, readMainnetNav } from "@bondfire/core";
import {
  DecisionLog,
  agentFromSecret,
  loadConfig,
  previewDecision,
  readCamp,
  latestLedger,
  referenceFor,
  runKeeper,
  type KeeperOptions,
} from "@bondfire/keeper";

import { rebalance } from "./rebalance.ts";
import { rogueKeeper } from "./rogue.ts";

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v.trim();
};

if (process.env["BONDFIRE_NETWORK"] && process.env["BONDFIRE_NETWORK"] !== "testnet") {
  throw new Error("the practice service runs on testnet only");
}
const cfg = loadConfig("testnet");
const chain = new Chain(NETWORKS.testnet);
if (chain.network.passphrase !== "Test SDF Network ; September 2015")
  throw new Error("not testnet");
const agent = agentFromSecret(env("AGENT_SECRET"), cfg);
const feePayer = Keypair.fromSecret(env("FEE_PAYER_SECRET"));
const rebalancer = Keypair.fromSecret(env("REBALANCER_SECRET"));
const apiKey = process.env["ANTHROPIC_API_KEY"];
const anthropic = apiKey ? new Anthropic({ apiKey }) : null;
const log = new DecisionLog(process.env["LOG_DIR"] ?? "decision-log", "testnet");
const dailyModelCalls = Number(process.env["DAILY_MODEL_CALLS"] ?? "200");

/** The model budget for the current UTC day; when spent, routes answer through the rule. */
const budget = { day: "", used: 0 };
function modelCallsLeft(): number {
  const day = new Date().toISOString().slice(0, 10);
  if (budget.day !== day) {
    budget.day = day;
    budget.used = 0;
  }
  return Math.max(0, dailyModelCalls - budget.used);
}

const alert = (event: string, detail: Record<string, string | number>) => {
  // Allowlisted fields only: no keys, signatures, prompts or request bodies.
  process.stderr.write(`${JSON.stringify({ alert: event, ...detail })}\n`);
};

function keeperOptions(only?: string[]): KeeperOptions {
  return {
    chain,
    cfg,
    agent,
    feePayer,
    anthropic,
    log,
    reference: referenceFor("testnet", chain),
    modelCallsLeft: modelCallsLeft(),
    buysPerRun: 20,
    alert,
    ...(only ? { only } : {}),
  };
}

const poolRef = {
  pool: cfg.pool,
  usdc: cfg.usdc,
  ustry: cfg.ustry,
  usdcIdx: cfg.usdcIdx,
  ustryIdx: cfg.ustryIdx,
};

async function rebalanceNow() {
  const nav = await readMainnetNav();
  return rebalance(chain, poolRef, rebalancer, nav.nav7);
}

/** JSON with bigints as decimal strings. */
const json = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)),
  ) as unknown;

const isCamp = (v: unknown): v is string => typeof v === "string" && /^C[A-Z2-7]{55}$/.test(v);

/** Per-IP limit: 10 requests a minute on the practice routes. */
const hits = new Map<string, number[]>();
function limited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 10;
}

/** One keeper-touching action at a time: the fee account's sequence is shared. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

const app = Fastify({ logger: { level: "info", redact: ["req.headers.authorization"] } });

app.addHook("onRequest", async (req, reply) => {
  if (req.url.startsWith("/api/") && limited(req.ip)) {
    await reply.code(429).send({ error: "rate_limited" });
  }
});

app.get("/healthz", () => ({
  ok: true,
  network: "testnet",
  model: anthropic !== null,
  modelCallsLeft: modelCallsLeft(),
}));

app.post("/api/practice/run-keeper", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  return serial(async () => {
    const rebalanced = await rebalanceNow();
    const before = modelCallsLeft();
    const outcomes = await runKeeper(keeperOptions([camp]));
    budget.used += outcomes.filter(
      (o) => o.result !== "skipped" && o.record.record.decider === "model",
    ).length;
    return json({
      rebalanced,
      outcomes,
      model: anthropic !== null && before > 0 ? "available" : "fixed rule",
    });
  });
});

// `Buy by rule now` (SPEC 5.4 step 4): the same keeper run on the fixed rule
// only, for a camp whose model chose to wait. The rule buys at once.
app.post("/api/practice/buy-by-rule", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  return serial(async () => {
    const rebalanced = await rebalanceNow();
    const outcomes = await runKeeper({ ...keeperOptions([camp]), anthropic: null });
    return json({ rebalanced, outcomes, model: "fixed rule" });
  });
});

app.get("/api/practice/decision", async (req, reply) => {
  const camp = (req.query as { vault?: unknown }).vault;
  if (!isCamp(camp)) return reply.code(400).send({ error: "vault" });
  const before = modelCallsLeft();
  const preview = await previewDecision(keeperOptions(), camp);
  if (preview.result === "decided" && preview.decider === "model") budget.used++;
  return json({ ...preview, model: anthropic !== null && before > 0 ? "available" : "fixed rule" });
});

app.post("/api/practice/rogue", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  const state = await readCamp(chain, cfg, camp, await latestLedger(chain));
  if ("skip" in state && state.skip !== "below_min_buy") {
    return reply.code(409).send({ error: "camp_has_no_published_keeper", reason: state.skip });
  }
  const keeper = "skip" in state ? null : state.keeper;
  const info =
    keeper ??
    ((await chain.read(camp, "keeper")) as {
      buy_rule: number;
      pay_rule: number;
      max_price: bigint;
    });
  const results = await rogueKeeper(
    chain,
    {
      factory: cfg.factory,
      mldsaVerifier: cfg.mldsaVerifier,
      lmsVerifier: cfg.lmsVerifier,
      ...poolRef,
    },
    agent,
    feePayer.publicKey(),
    {
      camp,
      rules: { buy: info.buy_rule, pay: info.pay_rule },
      maxPrice: info.max_price,
      remaining: "skip" in state ? 0n : state.remaining,
      ustryHeld: (await chain.read(cfg.ustry, "balance", [addr(camp)])) as bigint,
      usdcHeld: (await chain.read(cfg.usdc, "balance", [addr(camp)])) as bigint,
    },
  );
  return json({
    results,
    note: "Rejected in simulation: each request ran the camp's checks in enforce mode. An attack the camp's balance cannot cover is reported as not run.",
  });
});

app.post("/api/practice/rebalance", async () => serial(async () => json(await rebalanceNow())));

const staticDir = resolve(process.env["STATIC_DIR"] ?? "apps/web/dist");
if (existsSync(staticDir)) {
  const { default: fastifyStatic } = await import("@fastify/static");
  await app.register(fastifyStatic, { root: staticDir });
  // The gift page; in production it is its own origin (gift.<domain>/c/<camp>).
  app.get("/c/:camp", (_req, reply) => reply.sendFile("gift.html"));
}

// The keeper loop (every 15 minutes) and the rebalancer (hourly), in process.
const every = (ms: number, task: () => Promise<unknown>) =>
  setInterval(() => {
    serial(task).catch((error: unknown) => {
      alert("loop_failed", {
        error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
      });
    });
  }, ms);
every(15 * 60_000, async () => {
  const outcomes = await runKeeper(keeperOptions());
  budget.used += outcomes.filter(
    (o) => o.result !== "skipped" && o.record.record.decider === "model",
  ).length;
});
every(60 * 60_000, rebalanceNow);

await app.listen({ host: "0.0.0.0", port: Number(process.env["PORT"] ?? "8080") });
