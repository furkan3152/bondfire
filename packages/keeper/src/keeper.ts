/**
 * One keeper run over every camp of the factory (SPEC 3.7). Code decides
 * eligibility, hard stops, the clock and the route; the model (or the fixed
 * rule) decides only whether to buy now and how much; the contracts bound
 * whatever is submitted.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  Chain,
  SimulationError,
  agentSigner,
  calls,
  submitCampCall,
  type CampConfig,
  type MlDsaKeyPair,
  type SorobanResult,
} from "@bondfire/core";
import type { Keypair } from "@stellar/stellar-sdk";

import { NAV_MAX_AGE, PERIOD, QUOTE_SLIPPAGE_BPS } from "./constants.ts";
import {
  decide,
  type AnomalyFlag,
  type DeciderData,
  type NavView,
  type PricePoint,
} from "./decider.ts";
import type { DecisionLog } from "./log.ts";
import {
  LedgerClock,
  campWaiting,
  latestLedger,
  listCamps,
  poolProblem,
  quote,
  readCamp,
  reserves,
  type CampState,
  type NetworkConfig,
  type Quote,
} from "./reader.ts";
import {
  signRecord,
  type DecisionInputs,
  type DecisionRecord,
  type SignedRecord,
} from "./record.ts";
import { route, ruleDecision, type RuleCause } from "./route.ts";
import { validateAnswer } from "./validate.ts";

/** Seconds per ledger used only to turn `recheck_after_hours` into ledgers. */
const LEDGER_SECONDS = 5;
const RECENT_PRICES = 12;

export interface KeeperOptions {
  chain: Chain;
  cfg: NetworkConfig & { mldsaVerifier: string };
  agent: MlDsaKeyPair;
  /** Pays keeper buys (SPEC decision 14). */
  feePayer: Keypair;
  /** `null` runs the fixed rule only (no model configured on this network). */
  anthropic: Anthropic | null;
  model?: string;
  log: DecisionLog;
  /** Reference price for the model and the anomaly flags. */
  reference: () => Promise<NavView>;
  /** Model calls left in this run's token budget. */
  modelCallsLeft: number;
  /** Buys this run may submit; half is reserved for camps that bought before. */
  buysPerRun: number;
  /** Only these camps (for `run-keeper` on one practice camp). */
  only?: string[];
  alert?: (event: string, detail: Record<string, string | number>) => void;
}

export type CampOutcome =
  | { camp: string; result: "skipped"; reason: string }
  | { camp: string; result: "waited"; record: SignedRecord }
  | { camp: string; result: "bought"; record: SignedRecord; hash: string };

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export async function runKeeper(o: KeeperOptions): Promise<CampOutcome[]> {
  const { chain, cfg } = o;
  if (hex(sha256(o.agent.publicKey)) !== cfg.agentKeyHash) {
    throw new Error("the agent key is not the published agent key of this network");
  }
  const alert = o.alert ?? (() => undefined);
  const ledger = await latestLedger(chain);
  const camps = o.only ?? (await listCamps(chain, cfg));
  const outcomes: CampOutcome[] = [];
  const clock = new LedgerClock(chain);

  // Steps 1 and 3 for every camp first, so the run serves the oldest wait first.
  const ready: { state: CampState; waiting: number }[] = [];
  for (const camp of camps) {
    try {
      const state = await readCamp(chain, cfg, camp, ledger);
      if ("skip" in state) {
        outcomes.push({ camp, result: "skipped", reason: state.skip });
        continue;
      }
      ready.push({ state, waiting: await campWaiting(chain, cfg, state, clock) });
    } catch {
      // An RPC error skips the camp and alerts; it never sets waiting to 0.
      alert("rpc_error", { camp });
      outcomes.push({ camp, result: "skipped", reason: "rpc_error" });
    }
  }
  ready.sort((a, b) => b.waiting - a.waiting);
  if (ready.length === 0) return outcomes;

  const problem = await poolProblem(chain, cfg);
  if (problem !== null) {
    alert(problem, { pool: cfg.pool });
    return [
      ...outcomes,
      ...ready.map(({ state }) => ({
        camp: state.camp,
        result: "skipped" as const,
        reason: problem,
      })),
    ];
  }

  let modelCallsLeft = o.modelCallsLeft;
  let buysLeftNew = Math.floor(o.buysPerRun / 2);
  let buysLeft = o.buysPerRun;
  let reference: NavView | null = null;
  const poolReserves = await reserves(chain, cfg);

  for (const { state, waiting } of ready) {
    const camp = state.camp;
    if (buysLeft === 0 || (state.buys === 0 && buysLeftNew === 0)) {
      outcomes.push({ camp, result: "skipped", reason: "run_budget" });
      continue;
    }
    // Step 2: the price test the chain applies, on a quote for the whole cap.
    const capQuote = await quote(chain, cfg, state.cap, state.keeper.max_price);
    if (capQuote.out < capQuote.guardFloor) {
      alert("price_above_cap", { camp, price: Number(capQuote.price) });
      outcomes.push({ camp, result: "skipped", reason: "price_above_cap" });
      continue;
    }

    let history: SignedRecord[] | null;
    try {
      history = o.log.read(camp);
    } catch {
      history = null;
    }
    const lastModel = history?.filter((r) => r.record.decider === "model").at(-1)?.record;
    const r = route({
      modelConfigured: o.anthropic !== null,
      cap: state.cap,
      waiting,
      modelCallsInWindow:
        history === null
          ? null
          : history.filter((h) => h.record.decider === "model" && h.record.ledger > ledger - PERIOD)
              .length,
      tokenBudgetLeft: modelCallsLeft > 0,
      recheckAt:
        lastModel?.recheck_after_hours != null
          ? lastModel.ledger + (lastModel.recheck_after_hours * 3600) / LEDGER_SECONDS
          : null,
      now: ledger,
    });
    if (r.path === "skip") {
      outcomes.push({ camp, result: "skipped", reason: r.reason });
      continue;
    }

    reference ??= await o.reference();
    const inputs: DecisionInputs = {
      fuel: state.fuel,
      remaining: state.remaining,
      weekly_limit: state.keeper.weekly_limit,
      max_price: state.keeper.max_price,
      cap: state.cap,
      waiting_hours: Number.isFinite(waiting) ? Math.floor(waiting / 3600) : null,
      quote_out: capQuote.out,
      quote_price: capQuote.price,
      guard_floor: capQuote.guardFloor,
      nav: reference.nav === null ? null : BigInt(reference.nav),
      nav_age_seconds: reference.age_seconds,
      reserves: poolReserves,
    };

    const decision = await decideFor(
      o,
      r,
      state,
      waiting,
      reference,
      history ?? [],
      capQuote,
      poolReserves,
      camps.indexOf(camp),
      alert,
    );
    if (r.path === "model" && o.anthropic !== null) modelCallsLeft--;

    if (decision.action === "skip") {
      // Rule skips go to the run log only.
      outcomes.push({ camp, result: "skipped", reason: `grace_${decision.cause ?? "rule"}` });
      continue;
    }

    let hash: string | null = null;
    if (decision.action === "buy") {
      try {
        hash = (await buy(o, state, decision.amount)).hash;
        buysLeft--;
        if (state.buys === 0) buysLeftNew--;
      } catch (error) {
        alert("buy_failed", {
          camp,
          code: error instanceof SimulationError ? (error.contractCode ?? 0) : 0,
        });
        outcomes.push({ camp, result: "skipped", reason: "buy_failed" });
        continue;
      }
    }

    const record: DecisionRecord = {
      v: 1,
      network: cfg.network,
      camp,
      ledger,
      inputs,
      immediate_quote: capQuote.out,
      action: decision.action,
      amount: decision.amount,
      reason_code: decision.reason,
      note: decision.note,
      recheck_after_hours: decision.recheck,
      decider: decision.decider,
      cause: decision.cause,
      model_response: decision.response,
      tx_hash: hash,
    };
    const signed = signRecord(record, o.agent);
    const refused = o.log.accepts(signed, o.agent.publicKey, ledger);
    if (refused === null) o.log.append(signed);
    else alert("record_refused", { camp, reason: refused });
    outcomes.push(
      hash === null
        ? { camp, result: "waited", record: signed }
        : { camp, result: "bought", record: signed, hash },
    );
  }
  o.log.publish(`keeper run at ledger ${String(ledger)}`);
  return outcomes;
}

interface Decision {
  action: "buy" | "wait" | "skip";
  amount: bigint;
  decider: "model" | "rule";
  cause: RuleCause | null;
  reason: DecisionRecord["reason_code"];
  note: string | null;
  recheck: number | null;
  response: DecisionRecord["model_response"];
}

function byRule(
  cause: RuleCause,
  state: CampState,
  waiting: number,
  response: Decision["response"],
): Decision {
  const rule = ruleDecision(cause, state.cap, waiting);
  return {
    action: rule.action,
    amount: rule.action === "buy" ? rule.amount : 0n,
    decider: "rule",
    cause,
    reason: null,
    note: null,
    recheck: null,
    response,
  };
}

/** Steps 5 and 6, with the fixed rule wherever the model is not used or fails. */
async function decideFor(
  o: KeeperOptions,
  r: Exclude<ReturnType<typeof route>, { path: "skip" }>,
  state: CampState,
  waiting: number,
  reference: NavView,
  history: SignedRecord[],
  capQuote: Quote,
  poolReserves: bigint[],
  index: number,
  alert: (event: string, detail: Record<string, string | number>) => void,
): Promise<Decision> {
  if (r.path === "rule" || o.anthropic === null) {
    return byRule(r.path === "rule" ? r.cause : "no_model_configured", state, waiting, null);
  }
  const data = deciderData(o, state, waiting, reference, history, capQuote, poolReserves, index);
  const result = await decide(o.anthropic, data, o.model);
  if (result.kind === "failure") {
    alert(result.cause, { camp: state.camp, detail: result.detail });
    return byRule(result.cause, state, waiting, result.response);
  }
  const checked = validateAnswer(result.raw, state.cap);
  if (!checked.ok) {
    alert("model_invalid", { camp: state.camp, error: checked.error });
    return byRule("model_invalid", state, waiting, result.response);
  }
  const a = checked.answer;
  return {
    action: a.action,
    amount: a.amount,
    decider: "model",
    cause: null,
    reason: a.reasonCode,
    note: a.note,
    recheck: a.recheckAfterHours,
    response: result.response,
  };
}

/** Step 7: `out_min = max(guard floor, quote x 0.995)`, two attempts. */
async function buy(o: KeeperOptions, state: CampState, amount: bigint): Promise<SorobanResult> {
  const campCfg: CampConfig = {
    factory: o.cfg.factory,
    mldsaVerifier: o.cfg.mldsaVerifier,
    lmsVerifier: "",
    pool: o.cfg.pool,
    usdc: o.cfg.usdc,
    ustry: o.cfg.ustry,
    usdcIdx: o.cfg.usdcIdx,
    ustryIdx: o.cfg.ustryIdx,
  };
  const rules = { buy: state.keeper.buy_rule, pay: state.keeper.pay_rule };
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const q = await quote(o.chain, o.cfg, amount, state.keeper.max_price);
    const fromQuote = (q.out * (10_000n - QUOTE_SLIPPAGE_BPS)) / 10_000n;
    const outMin = fromQuote > q.guardFloor ? fromQuote : q.guardFloor;
    try {
      return await submitCampCall(
        o.chain,
        o.feePayer,
        calls.swap(campCfg, state.camp, o.cfg.usdcIdx, o.cfg.ustryIdx, amount, outMin),
        state.camp,
        agentSigner(o.chain, campCfg, o.agent, rules),
      );
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function deciderData(
  o: KeeperOptions,
  state: CampState,
  waiting: number,
  reference: NavView,
  history: SignedRecord[],
  capQuote: Quote,
  poolReserves: bigint[],
  index: number,
): DeciderData {
  const recentPrices: PricePoint[] = history.slice(-RECENT_PRICES).map((h) => ({
    ledger: h.record.ledger,
    pool_price: Number(h.record.inputs.quote_price),
    nav: h.record.inputs.nav === null ? null : Number(h.record.inputs.nav),
  }));
  recentPrices.push({
    ledger: state.ledger,
    pool_price: Number(capQuote.price),
    nav: reference.nav,
  });

  const flags: AnomalyFlag[] = [];
  const ref = BigInt(reference.reference_price);
  const premiumBps = ref > 0n ? ((capQuote.price - ref) * 10_000n) / ref : 0n;
  if (o.cfg.network === "mainnet") {
    if (premiumBps > 50n) flags.push("premium_above_threshold");
    if (reference.age_seconds !== null && reference.age_seconds > NAV_MAX_AGE)
      flags.push("nav_stale");
  } else if (premiumBps > 100n || premiumBps < -100n) {
    flags.push("off_target");
  }
  // Reserves moved sharply: the USTRY side changed by more than 10% since the last record.
  const before = history.at(-1)?.record.inputs.reserves[o.cfg.ustryIdx];
  const now = poolReserves[o.cfg.ustryIdx];
  if (before !== undefined && now !== undefined) {
    const was = before;
    const delta = now > was ? now - was : was - now;
    if (was > 0n && delta * 10n > was) flags.push("reserves_moved");
  }

  return {
    campAlias: `camp-${String(index)}`,
    cap: state.cap,
    camp: {
      fuel: Number(state.fuel),
      remaining: Number(state.remaining),
      weekly_limit: Number(state.keeper.weekly_limit),
      max_price: Number(state.keeper.max_price),
      window_ledgers_left: state.windowLedgersLeft,
      hours_fuel_waiting: Number.isFinite(waiting) ? Math.floor(waiting / 3600) : null,
    },
    quote: async (amount: bigint) => {
      const q = await quote(o.chain, o.cfg, amount, state.keeper.max_price);
      return { out: Number(q.out), price: Number(q.price), guard_floor: Number(q.guardFloor) };
    },
    nav: reference,
    recentPrices,
    flags,
  };
}

export type Preview =
  | { camp: string; result: "skipped"; reason: string }
  | {
      camp: string;
      result: "decided";
      route: "model" | "rule";
      action: Decision["action"];
      amount: bigint;
      cap: bigint;
      decider: Decision["decider"];
      cause: RuleCause | null;
      reasonCode: Decision["reason"];
      note: string | null;
      recheckAfterHours: number | null;
      waitingHours: number | null;
      immediateQuote: bigint;
    };

/**
 * What the keeper would decide for one camp now, without buying or
 * recording anything (the practice route `GET /api/practice/decision`).
 */
export async function previewDecision(o: KeeperOptions, camp: string): Promise<Preview> {
  const { chain, cfg } = o;
  const ledger = await latestLedger(chain);
  const state = await readCamp(chain, cfg, camp, ledger);
  if ("skip" in state) return { camp, result: "skipped", reason: state.skip };
  const waiting = await campWaiting(chain, cfg, state, new LedgerClock(chain));
  const problem = await poolProblem(chain, cfg);
  if (problem !== null) return { camp, result: "skipped", reason: problem };
  const capQuote = await quote(chain, cfg, state.cap, state.keeper.max_price);
  if (capQuote.out < capQuote.guardFloor)
    return { camp, result: "skipped", reason: "price_above_cap" };
  let history: SignedRecord[] | null;
  try {
    history = o.log.read(camp);
  } catch {
    history = null;
  }
  const r = route({
    modelConfigured: o.anthropic !== null,
    cap: state.cap,
    waiting,
    modelCallsInWindow:
      history === null
        ? null
        : history.filter((h) => h.record.decider === "model" && h.record.ledger > ledger - PERIOD)
            .length,
    tokenBudgetLeft: o.modelCallsLeft > 0,
    // A preview always asks: a pending re-check only delays the hosted run.
    recheckAt: null,
    now: ledger,
  });
  if (r.path === "skip") return { camp, result: "skipped", reason: r.reason };
  const d = await decideFor(
    o,
    r,
    state,
    waiting,
    await o.reference(),
    history ?? [],
    capQuote,
    await reserves(chain, cfg),
    0,
    o.alert ?? (() => undefined),
  );
  return {
    camp,
    result: "decided",
    route: r.path,
    action: d.action,
    amount: d.amount,
    cap: state.cap,
    decider: d.decider,
    cause: d.cause,
    reasonCode: d.reason,
    note: d.note,
    recheckAfterHours: d.recheck,
    waitingHours: Number.isFinite(waiting) ? Math.floor(waiting / 3600) : null,
    immediateQuote: capQuote.out,
  };
}
