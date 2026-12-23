/**
 * The testnet service: the practice routes,
 * an in-process keeper loop (first a minute after start, then every 15
 * minutes) over every camp, with the rebalancer before each camp's turn and
 * after the run (loop.ts; there is no separate hourly rebalance).
 * It holds testnet secrets only and refuses to start on mainnet.
 *
 *   POST /api/feedback                         the feedback form's answers (feedback.ts)
 *   GET  /healthz                              also `nextRunAt` (Unix ms), `buyByRule: true`,
 *                                              `lastLoop` ({ finished, running }: what the last
 *                                              finished loop run and the current one did, loop.ts)
 *                                              and `commit` (the deployed git commit, or null)
 *   POST /api/practice/run-keeper   { camp }   rebalance, then the real keeper for one camp
 *   POST /api/practice/buy-by-rule  { camp }   the same, decided by the fixed rule (no model call);
 *                                              only after a model `wait` (see routes.ts)
 *   GET  /api/practice/decision?vault=C...     the keeper's decision without acting
 *   POST /api/practice/rogue        { camp }   the five rogue-keeper requests
 *   POST /api/practice/rebalance              move the practice pool back to NAV
 *   POST /api/practice/dip                    sell the service's practice bonds into the practice
 *                                              pool until it is 3% under NAV: a dip to buy, gone after
 *                                              the next loop run (packages/practice/README.md); at
 *                                              most one in 5 minutes for the whole service
 *
 * Environment: AGENT_SECRET, FEE_PAYER_SECRET, REBALANCER_SECRET, optional
 * ANTHROPIC_API_KEY (without it every decision is the fixed rule, and the
 * routes say so), optional CHANNELS_API_KEY (keeper buys through
 * OpenZeppelin Channels; the rogue requests stay on the local fee account),
 * FEEDBACK_DATABASE_URL (without it the form says that nothing was saved),
 * KEEPER_MODEL, LOG_DIR, PORT, DAILY_MODEL_CALLS, STATIC_DIR, TRUST_PROXY_HOPS
 * (default 1, see `PROXY_HOPS` in http.ts).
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
import { Chain, NETWORKS, addr, readMainnetNav, readPass } from "@bondfire/core";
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
  type Ineligible,
  type KeeperOptions,
} from "@bondfire/keeper";

import { feedbackRoute, feedbackTable } from "./feedback.ts";
import { PROXY_HOPS, createApp } from "./http.ts";
import { keeperLoop } from "./loop.ts";
import { makeDip, rebalance, type RebalanceFrom } from "./rebalance.ts";
import { rogueKeeper, rogueTarget } from "./rogue.ts";
import {
  ModelBudget,
  ModelWaits,
  deployedCommit,
  isCamp,
  keeperRoutes,
  keeperRun,
  modeOptions,
  type KeeperMode,
  type LatestRecord,
} from "./routes.ts";
import { notFoundPage } from "./notfound.ts";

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

/**
 * The model budget for the current UTC day, and each client address's share
 * of it; when either is spent, runs are decided by the rule.
 */
const budget = new ModelBudget(dailyModelCalls);
const modelCallsLeft = () => budget.left();

/**
 * The keeper's options. `ip` is the client that asked for the run, null for
 * the service's own loop; past its share of the day's model calls its run
 * is decided by the rule.
 */
function keeperOptions(
  only?: string[],
  campLock?: KeeperOptions["campLock"],
  mode: KeeperMode = "keeper",
  ip: string | null = null,
): KeeperOptions {
  return {
    chain,
    cfg,
    agent,
    feePayer: keeperFeePayer,
    // `Buy by rule now` never reaches the model: no client, and the rule decides.
    ...modeOptions(mode, budget.mayAsk(ip) ? anthropic : null),
    model: cfg.model,
    log,
    reference: referenceFor("testnet", chain),
    modelCallsLeft: modelCallsLeft(),
    // Every model request counts, including one whose answer the rule replaced.
    onModelCall: () => {
      budget.record(ip);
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

async function rebalanceNow(from: RebalanceFrom = "either") {
  const nav = await readMainnetNav();
  return rebalance(chain, poolRef, rebalancer, nav.nav7, from);
}

/** JSON with bigints as decimal strings. */
const json = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)),
  ) as unknown;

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

const proxyHops = Number(process.env["TRUST_PROXY_HOPS"] ?? PROXY_HOPS);
if (!Number.isInteger(proxyHops) || proxyHops < 1) throw new Error("TRUST_PROXY_HOPS");
const app = createApp({ proxyHops });

app.setErrorHandler((error: FastifyError, req, reply) => {
  // Logged in full; the client gets a fixed code, never RPC or stack text.
  req.log.error({ err: error }, "request failed");
  const status = error.statusCode !== undefined && error.statusCode < 500 ? error.statusCode : 500;
  void reply.code(status).send({ error: status === 500 ? "internal" : "bad_request" });
});

/** The keeper loop's period; `nextRunAt` is when its next run starts. */
const KEEPER_PERIOD_MS = 15 * 60_000;
/**
 * The first run after a start: soon, so a restart or deploy does not leave
 * camps a full period without a run, but after the server is listening.
 */
const FIRST_RUN_MS = 60_000;
let nextRunAt = Date.now() + FIRST_RUN_MS;
const loop = keeperLoop({
  rebalance: rebalanceNow,
  runKeeper: (campLock) => runKeeper(keeperOptions(undefined, campLock)),
  serial,
  onError: (step, error) => {
    alert("loop_failed", {
      step,
      error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
    });
  },
});

/** The camp's local decision records, for {@link ModelWaits}; an unreadable log counts as none. */
function latestRecord(camp: string): LatestRecord {
  try {
    const records = log.read(camp);
    const last = records.at(-1)?.record;
    return {
      count: records.length,
      modelWait: last?.decider === "model" && last.action === "wait",
    };
  } catch {
    return { count: 0, modelWait: false };
  }
}
const modelWaits = new ModelWaits(latestRecord);

const runForRoute = keeperRun({
  rebalance: () => rebalanceNow("above"),
  runKeeper,
  options: (camp, mode, ip) => keeperOptions([camp], undefined, mode, ip),
  modelAvailable: (ip) => anthropic !== null && budget.mayAsk(ip),
  onRebalanceError: (error) => {
    alert("route_rebalance_failed", {
      error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
    });
  },
});

keeperRoutes(app, {
  knownCamp,
  modelWaited: (camp, ip) => modelWaits.allows(camp, ip),
  serial,
  run: async (camp: string, mode: KeeperMode, ip: string) =>
    json(await modelWaits.track(camp, mode, ip, () => runForRoute(camp, mode, ip))),
  rebalance: async () => json(await rebalanceNow()),
  dip: async () => {
    const nav = await readMainnetNav();
    const dip = await makeDip(chain, poolRef, rebalancer, nav.nav7);
    return { traded: dip.hash !== null, reply: json({ ...dip, value: nav.nav7 }) };
  },
  health: () => ({
    ok: true,
    network: "testnet",
    keeper: anthropic !== null && modelCallsLeft() > 0 ? "AI" : "fixed rule",
    model: anthropic !== null,
    modelId: anthropic !== null ? cfg.model : null,
    modelCallsLeft: modelCallsLeft(),
    feePayer: keeperFeePayer.kind,
    records,
    lastLoop: loop.last(),
    commit: deployedCommit(process.env),
  }),
  nextRunAt: () => nextRunAt,
});

app.get("/api/practice/decision", async (req, reply) => {
  const camp = (req.query as { vault?: unknown }).vault;
  if (!isCamp(camp)) return reply.code(400).send({ error: "vault" });
  if (!(await knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
  const before = modelCallsLeft();
  // A preview never asks the model: a plain GET must not spend the day's model calls.
  const preview = await previewDecision({ ...keeperOptions(), anthropic: null }, camp);
  return json({ ...preview, model: anthropic !== null && before > 0 ? "available" : "fixed rule" });
});

/** Why a camp whose pass is in force has no buy due; its pass can still be attacked. */
const PASS_IN_FORCE = new Set<Ineligible>([
  "bought_this_period",
  "history_unclear",
  "below_min_buy",
]);

app.post("/api/practice/rogue", async (req, reply) => {
  const camp = (req.body as { camp?: unknown } | null)?.camp;
  if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
  if (!(await knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
  const ledger = await latestLedger(chain);
  const state = await readCamp(chain, cfg, camp, ledger);
  if ("skip" in state && !PASS_IN_FORCE.has(state.skip)) {
    // A pass that has not started names its first ledger, so the app can say when it starts.
    const notBefore =
      state.skip === "not_yet_valid"
        ? ((await readPass(chain, camp, cfg.swapGuard, ledger))?.notBefore ?? null)
        : null;
    return reply.code(409).send({
      error: "camp_has_no_published_keeper",
      reason: state.skip,
      ...(notBefore === null ? {} : { notBefore, ledger }),
    });
  }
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
    await rogueTarget(chain, cfg, camp, ledger),
  );
  // Each result names the control that refused it (rogue.ts `controlFor`); the web app explains.
  return json({ results });
});

const feedbackUrl = process.env["FEEDBACK_DATABASE_URL"];
if (!feedbackUrl) alert("feedback_not_set", {});
feedbackRoute(
  app,
  feedbackUrl ? feedbackTable(feedbackUrl, deployedCommit(process.env)) : null,
  (code) => {
    alert("feedback_not_saved", { code });
  },
);

const staticDir = resolve(process.env["STATIC_DIR"] ?? "apps/web/dist");
if (existsSync(staticDir)) {
  const { default: fastifyStatic } = await import("@fastify/static");
  await app.register(fastifyStatic, { root: staticDir });
  // The gift page; it shares this origin (see docs/THREAT_MODEL.md).
  // A link copied with a trailing slash opens it too.
  app.get("/c/:camp", (_req, reply) => reply.sendFile("gift.html"));
  app.get("/c/:camp/", (_req, reply) => reply.sendFile("gift.html"));
  // A short address to pass on.
  app.get("/feedback", (_req, reply) => reply.sendFile("feedback.html"));
}

// A page in words for a person, JSON for the API.
app.setNotFoundHandler((req, reply) => {
  const page = notFoundPage(req.method, req.url, req.headers.accept);
  void reply.code(404).type(page.type).send(page.body);
});

// The keeper loop, in process: once a minute after start, then every 15 minutes.
const tick = () => {
  nextRunAt = Date.now() + KEEPER_PERIOD_MS;
  void loop.tick();
};
setTimeout(() => {
  tick();
  setInterval(tick, KEEPER_PERIOD_MS);
}, FIRST_RUN_MS);

await app.listen({ host: "0.0.0.0", port: Number(process.env["PORT"] ?? "8080") });
