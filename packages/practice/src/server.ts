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
 * ANTHROPIC_API_KEY (without it every decision is the fixed rule, and the
 * routes say so), optional CHANNELS_API_KEY (keeper buys through
 * OpenZeppelin Channels; the rogue requests stay on the local fee account),
 * KEEPER_MODEL, LOG_DIR, PORT, DAILY_MODEL_CALLS, STATIC_DIR.
 *
 * Decision records: when LOG_DIR is a checkout of the testnet log
 * repository, each run commits and pushes its records. Otherwise (the
 * hosted service today) records stay on the instance's disk, are not
 * published and are lost on restart; `/healthz` reports `records: "local"`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { FastifyError } from "fastify";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, NETWORKS, addr, readMainnetNav } from "@bondfire/core";
import {
  DecisionLog,
  LocalAccountFeePayer,
  agentFromSecret,
  loadConfig,
  previewDecision,
  readCamp,
  latestLedger,
  referenceFor,
  runKeeper,
  selectFeePayer,
  type KeeperOptions,
} from "@bondfire/keeper";

import { createApp } from "./http.ts";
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
const alert = (event: string, detail: Record<string, string | number>) => {
  // Allowlisted fields only: no keys, signatures, prompts or request bodies.
  process.stderr.write(`${JSON.stringify({ alert: event, ...detail })}\n`);
};

const keeperFeePayer = selectFeePayer({
  network: "testnet",
  channelsApiKey: process.env["CHANNELS_API_KEY"],
  local: new LocalAccountFeePayer(feePayer),
  simulationSource: feePayer.publicKey(),
  onFallback: (reason) => {
    alert("fee_payer_fallback", { reason });
  },
});
const logDir = process.env["LOG_DIR"] ?? "decision-log";
const log = new DecisionLog(logDir, "testnet");
const records = existsSync(join(logDir, ".git")) ? "published" : "local";
if (records === "local") alert("decision_log_local", { dir: "LOG_DIR is not a git checkout" });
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

function keeperOptions(only?: string[], campLock?: KeeperOptions["campLock"]): KeeperOptions {
  return {
    chain,
    cfg,
    agent,
    feePayer: keeperFeePayer,
    anthropic,
    model: cfg.model,
    log,
    reference: referenceFor("testnet", chain),
    modelCallsLeft: modelCallsLeft(),
    // Every model request counts, including one whose answer the rule replaced.
    onModelCall: () => {
      modelCallsLeft();
      budget.used++;
    },
    buysPerRun: 20,
    alert,
    ...(only ? { only } : {}),
    ...(campLock ? { campLock } : {}),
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

/** Whether `camp` was created by this network's factory; RPC error text never reaches the client. */
async function knownCamp(camp: string): Promise<boolean> {
  return (await chain.read(cfg.factory, "is_vault", [addr(camp)])) === true;
}

/** One keeper-touching action at a time: the fee account's sequence is shared. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

const app = createApp();

app.setErrorHandler((error: FastifyError, req, reply) => {
  // Logged in full; the client gets a fixed code, never RPC or stack text.
  req.log.error({ err: error }, "request failed");
  const status = error.statusCode !== undefined && error.statusCode < 500 ? error.statusCode : 500;
  void reply.code(status).send({ error: status === 500 ? "internal" : "bad_request" });
});

app.get("/healthz", () => ({
  ok: true,
  network: "testnet",
  keeper: anthropic !== null && modelCallsLeft() > 0 ? "AI" : "fixed rule",
  model: anthropic !== null,
  modelId: anthropic !== null ? cfg.model : null,
  modelCallsLeft: modelCallsLeft(),
  feePayer: keeperFeePayer.kind,
  records,
}));

app.post("/api/practice/run-keeper", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  return serial(async () => {
    const rebalanced = await rebalanceNow();
    const before = modelCallsLeft();
    const outcomes = await runKeeper(keeperOptions([camp]));
    return json({
      rebalanced,
      outcomes,
      model: anthropic !== null && before > 0 ? "available" : "fixed rule",
    });
  });
});

app.get("/api/practice/decision", async (req, reply) => {
  const camp = (req.query as { vault?: unknown }).vault;
  if (!isCamp(camp)) return reply.code(400).send({ error: "vault" });
  if (!(await knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
  const before = modelCallsLeft();
  const preview = await previewDecision(keeperOptions(), camp);
  return json({ ...preview, model: anthropic !== null && before > 0 ? "available" : "fixed rule" });
});

app.post("/api/practice/rogue", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  if (!(await knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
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
const loopFailed = (error: unknown) => {
  alert("loop_failed", {
    error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
  });
};
// The loop's reads run outside the queue and each camp's turn is its own
// queued task, so an on-demand request waits for one camp, not the whole run.
let loopRunning = false;
setInterval(() => {
  if (loopRunning) return;
  loopRunning = true;
  runKeeper(keeperOptions(undefined, serial))
    .catch(loopFailed)
    .finally(() => {
      loopRunning = false;
    });
}, 15 * 60_000);
setInterval(() => {
  serial(rebalanceNow).catch(loopFailed);
}, 60 * 60_000);

await app.listen({ host: "0.0.0.0", port: Number(process.env["PORT"] ?? "8080") });
