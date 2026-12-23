/**
 * One keeper run over every camp of the factory (SPEC 3.7). Code decides
 * eligibility, which of the plan's buys is due (`due.ts`), hard stops, the
 * clock and the route; the model (or the fixed rule) decides only whether to
 * make that buy now and how much; the contracts bound whatever is submitted.
 *
 * The rule: regular buys of up to `amount` in all a period (one, when the
 * USDC is there), and with dip buying
 * one more in the period when its full price, pool fee included, is at
 * least 0.25% below the bond's value. The chain bounds the sum of a
 * period's buys but cannot tell a dip buy from a regular one: only this
 * code keeps the second buy for a dip.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  Chain,
  LEDGERS_PER_DAY,
  LEDGER_SECONDS,
  SimulationError,
  TransactionFailedError,
  agentSigner,
  calls,
  minOutFloor,
  toHex,
  type CampConfig,
  type MlDsaKeyPair,
  type SorobanResult,
} from "@bondfire/core";

import {
  DIP_BPS,
  NAV_MAX_AGE,
  NAV_PREMIUM_BPS,
  QUOTE_SLIPPAGE_BPS,
  SWAP_IN_LEDGER,
  deadlineOf,
  graceOf,
} from "./constants.ts";
import {
  decide,
  type AnomalyFlag,
  type DeciderData,
  type NavView,
  type PricePoint,
} from "./decider.ts";
import { campConfigOf } from "./config.ts";
import { leastBuy, markedAmount, type BuyKind } from "./due.ts";
import type { FeePayer } from "./fee-payer/index.ts";
import { OutcomeUnknownError } from "./fee-payer/outcome.ts";
import type { DecisionLog } from "./log.ts";
import {
  LedgerClock,
  READS_AT_ONCE,
  campWaiting,
  latestLedger,
  listCamps,
  mapAtOnce,
  poolProblem,
  quote,
  readCamp,
  readDue,
  reserves,
  type CampState,
  type KeeperInfo,
  type NetworkConfig,
  type Quote,
} from "./reader.ts";
import {
  RECORD_VERSION,
  signRecord,
  type DecisionInputs,
  type DecisionRecord,
  type SignedRecord,
} from "./record.ts";
import { route, ruleDecision, type RuleCause } from "./route.ts";
import { validateAnswer } from "./validate.ts";

const RECENT_PRICES = 12;

export interface KeeperOptions {
  chain: Chain;
  cfg: NetworkConfig & { mldsaVerifier: string; lmsVerifier: string };
  agent: MlDsaKeyPair;
  /** Pays keeper buys (SPEC decision 14). */
  feePayer: FeePayer;
  /** `null` runs the fixed rule only (no model configured on this network). */
  anthropic: Anthropic | null;
  /** The decider's model ID, from the network config. */
  model: string;
  log: DecisionLog;
  /** Reference price for the model and the anomaly flags. */
  reference: () => Promise<NavView>;
  /** Model calls left in this run's token budget. */
  modelCallsLeft: number;
  /** Called once per model request, whether or not its answer is used. */
  onModelCall?: () => void;
  /** Buys this run may submit; half is reserved for camps that bought before. */
  buysPerRun: number;
  /** Only these camps (for `run-keeper` on one practice camp). */
  only?: string[];
  /**
   * Testnet only (`Buy by rule now`): every camp is decided by the fixed
   * rule with cause `practice_request`, and the model is never asked. The
   * eligibility, price, budget and contract checks are unchanged.
   */
  ruleNow?: boolean;
  alert?: (event: string, detail: Record<string, string | number>) => void;
  /**
   * Runs each camp's turn (a fresh read, the decision and any buy) inside
   * this lock, so a caller can interleave other work between camps. The
   * shared reads before the turns run outside it.
   */
  campLock?: <T>(task: () => Promise<T>) => Promise<T>;
}

/** The error's class name for an alert: tells a code bug from an RPC failure. */
const errorKind = (error: unknown) =>
  error instanceof Error ? error.name || error.constructor.name : typeof error;

export type CampOutcome =
  | { camp: string; result: "skipped"; reason: string }
  | { camp: string; result: "waited"; kind: BuyKind; record: SignedRecord }
  | { camp: string; result: "bought"; kind: BuyKind; record: SignedRecord; hash: string };

export async function runKeeper(o: KeeperOptions): Promise<CampOutcome[]> {
  const { chain, cfg } = o;
  if (toHex(sha256(o.agent.publicKey)) !== cfg.agentKeyHash) {
    throw new Error("the agent key is not the published agent key of this network");
  }
  if (o.ruleNow === true && cfg.network !== "testnet") {
    throw new Error("a practice rule request runs on testnet only");
  }
  const alert = o.alert ?? (() => undefined);
  const ledger = await latestLedger(chain);
  const camps =
    o.only ??
    (await listCamps(chain, cfg, (index, error) => {
      alert("rpc_error", { vault_index: index, error: errorKind(error) });
    }));
  const outcomes: CampOutcome[] = [];
  const clock = new LedgerClock(chain);

  // How long the fuel has waited only decides when the model is asked and when the rule
  // stops waiting for it. Without a model the rule buys at once, so the event scan behind
  // the clock is not made: the public mainnet RPC refuses it or takes a minute a camp
  // (21 Dec 2026), and a camp whose clock cannot be read is skipped.
  const waitingOf = (state: CampState): Promise<number> =>
    o.anthropic === null
      ? Promise.resolve(Number.POSITIVE_INFINITY)
      : waitingFor(chain, cfg, state, clock);

  // Steps 1 and 3 for every camp first, so the run serves the oldest wait first.
  const ready: { state: CampState; waiting: number }[] = [];
  type Read = { state: CampState; waiting: number } | { camp: string; skipped: string };
  const reads = await mapAtOnce(camps, READS_AT_ONCE, async (camp): Promise<Read> => {
    try {
      const state = await readCamp(chain, cfg, camp, ledger);
      if ("skip" in state) return { camp, skipped: state.skip };
      return { state, waiting: await waitingOf(state) };
    } catch (error) {
      // An RPC error skips the camp and alerts; it never sets waiting to 0.
      alert("rpc_error", { camp, error: errorKind(error) });
      return { camp, skipped: "rpc_error" };
    }
  });
  for (const read of reads) {
    if ("skipped" in read) {
      outcomes.push({ camp: read.camp, result: "skipped", reason: read.skipped });
    } else ready.push(read);
  }
  // Every regular buy before any dip buy: a run's buys are limited, and the plan comes first.
  const dips = (r: { state: CampState }) => (r.state.kind === "dip" ? 1 : 0);
  ready.sort(
    (a, b) =>
      dips(a) - dips(b) ||
      (a.waiting === b.waiting
        ? a.state.lastBuyLedger - b.state.lastBuyLedger
        : b.waiting - a.waiting),
  );
  if (ready.length === 0) return outcomes;

  const skipAll = (reason: string) => [
    ...outcomes,
    ...ready.map(({ state }) => ({ camp: state.camp, result: "skipped" as const, reason })),
  ];
  let problem: Awaited<ReturnType<typeof poolProblem>>;
  let poolReserves: bigint[];
  try {
    problem = await poolProblem(chain, cfg);
    poolReserves = await reserves(chain, cfg);
  } catch (error) {
    // The pool reads are shared: without them no camp can be served this run.
    alert("rpc_error", { pool: cfg.pool, error: errorKind(error) });
    return skipAll("rpc_error");
  }
  if (problem !== null) {
    alert(problem, { pool: cfg.pool });
    return skipAll(problem);
  }

  const budget = {
    modelCallsLeft: o.modelCallsLeft,
    buysLeftNew: Math.floor(o.buysPerRun / 2),
    buysLeft: o.buysPerRun,
    reference: null as NavView | null,
  };
  const lock = o.campLock ?? (<T>(task: () => Promise<T>) => task());
  for (const { state: early, waiting: earlyWaiting } of ready) {
    const camp = early.camp;
    try {
      outcomes.push(
        await lock(async (): Promise<CampOutcome> => {
          // Inside a lock another task may have served this camp since the read phase.
          let state = early;
          let waiting = earlyWaiting;
          if (o.campLock !== undefined) {
            const now = await latestLedger(chain);
            const fresh = await readCamp(chain, cfg, camp, now);
            if ("skip" in fresh) return { camp, result: "skipped", reason: fresh.skip };
            state = fresh;
            waiting = await waitingOf(fresh);
          }
          return serveCamp(
            o,
            state,
            waiting,
            state.ledger,
            camps.indexOf(camp),
            poolReserves,
            budget,
          );
        }),
      );
    } catch (error) {
      // One camp's RPC failure never stops the run for the others.
      alert("rpc_error", { camp, error: errorKind(error) });
      outcomes.push({ camp, result: "skipped", reason: "rpc_error" });
    }
  }
  const publish = () => {
    try {
      o.log.publish(`keeper run at ledger ${String(ledger)}`);
    } catch {
      alert("log_publish_failed", { ledger });
    }
    return Promise.resolve();
  };
  await lock(publish);
  return outcomes;
}

interface RunBudget {
  modelCallsLeft: number;
  buysLeftNew: number;
  buysLeft: number;
  reference: NavView | null;
}

/** {@link campWaiting} for a regular buy. A dip buy waits for a price, not for a time. */
function waitingFor(
  chain: Chain,
  cfg: NetworkConfig,
  state: CampState,
  clock: LedgerClock,
): Promise<number> {
  return state.kind === "dip" ? Promise.resolve(0) : campWaiting(chain, cfg, state, clock);
}

/** Steps 2 and 4-8 for one camp. Throws only on a read error before any buy. */
async function serveCamp(
  o: KeeperOptions,
  state: CampState,
  waiting: number,
  ledger: number,
  index: number,
  poolReserves: bigint[],
  budget: RunBudget,
): Promise<CampOutcome> {
  const { chain, cfg } = o;
  const alert = o.alert ?? (() => undefined);
  const camp = state.camp;
  if (budget.buysLeft === 0 || (state.buys === 0 && budget.buysLeftNew === 0)) {
    return { camp, result: "skipped", reason: "run_budget" };
  }
  // Step 2: the price test the chain applies, on a quote for the whole cap.
  const capQuote = await quote(chain, cfg, state.cap, state.keeper.max_price);
  const readReference = () =>
    o.reference().catch((error: unknown) => {
      alert("nav_unreadable", { camp, error: errorKind(error) });
      return null;
    });

  // A dip buy must be cheap against the bond's value. No dip is the normal case, so no alert.
  let limit: bigint | undefined;
  if (state.kind === "dip") {
    budget.reference ??= await readReference();
    const dip = dipLimit(budget.reference, cfg.network);
    if (dip === null) return { camp, result: "skipped", reason: "nav_stale" };
    if (capQuote.out < minOutFloor(state.cap, dip)) {
      return { camp, result: "skipped", reason: "no_dip" };
    }
    limit = dip;
  }
  if (capQuote.out < capQuote.guardFloor) {
    alert("price_above_cap", { camp, price: Number(capQuote.price) });
    return { camp, result: "skipped", reason: "price_above_cap" };
  }

  // The owner's ceiling follows the pool price of the day the pass was signed, and anyone
  // can push that pool: on mainnet the fund's own price bounds every buy as well.
  // The dip limit is the tighter of the two.
  if (cfg.network === "mainnet" && limit === undefined) {
    budget.reference ??= await readReference();
    const fresh = navLimit(budget.reference);
    if (fresh === null) return { camp, result: "skipped", reason: "nav_stale" };
    if (capQuote.out < minOutFloor(state.cap, fresh)) {
      alert("price_above_nav", { camp, price: Number(capQuote.price) });
      return { camp, result: "skipped", reason: "price_above_nav" };
    }
    limit = fresh;
  }

  let history: SignedRecord[] | null;
  try {
    history = o.log.read(camp);
  } catch {
    history = null;
  }
  // The model's "look again later" is about the buy it was asked for.
  const lastModel = history
    ?.filter((r) => r.record.decider === "model" && r.record.kind === state.kind)
    .at(-1)?.record;
  const r: ReturnType<typeof route> =
    o.ruleNow === true
      ? { path: "rule", cause: "practice_request" }
      : route({
          modelConfigured: o.anthropic !== null,
          cap: state.cap,
          waiting,
          deadline: deadlineOf(state.keeper.period),
          modelCallsInWindow: modelCalls(history, ledger - state.keeper.period),
          tokenBudgetLeft: budget.modelCallsLeft > 0,
          recheckAt:
            lastModel?.recheck_after_hours != null
              ? lastModel.ledger + (lastModel.recheck_after_hours * 3600) / LEDGER_SECONDS
              : null,
          now: ledger,
        });
  if (r.path === "skip") return { camp, result: "skipped", reason: r.reason };

  // Testnet's stand-in bond has no feed: there only the model weighs the reference
  // price, and a reference that cannot be read does not stop the rule.
  const reference = (budget.reference ??= await o.reference().catch((error: unknown) => {
    if (r.path === "model") throw error;
    alert("nav_unreadable", { camp, error: errorKind(error) });
    return null;
  }));
  const inputs: DecisionInputs = {
    fuel: state.fuel,
    remaining: state.remaining,
    amount: state.keeper.amount,
    buys: state.keeper.buys,
    period: state.keeper.period,
    max_price: state.keeper.max_price,
    cap: state.cap,
    waiting_hours: Number.isFinite(waiting) ? Math.floor(waiting / 3600) : null,
    quote_out: capQuote.out,
    quote_price: capQuote.price,
    guard_floor: capQuote.guardFloor,
    nav: reference?.nav == null ? null : BigInt(reference.nav),
    nav_age_seconds: reference?.age_seconds ?? null,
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
    index,
    alert,
    () => {
      budget.modelCallsLeft--;
      o.onModelCall?.();
    },
  );

  // Rule skips go to the run log only.
  if (decision.action === "skip") {
    return { camp, result: "skipped", reason: `grace_${decision.cause ?? "rule"}` };
  }

  let hash: string | null = null;
  if (decision.action === "buy") {
    try {
      hash = (await buy(o, state, decision.amount, limit)).hash;
      budget.buysLeft--;
      if (state.buys === 0) budget.buysLeftNew--;
    } catch (error) {
      if (error instanceof OutcomeUnknownError) {
        // The next run reads the camp's allowance from chain, so a buy that did land is counted.
        budget.buysLeft--;
        if (state.buys === 0) budget.buysLeftNew--;
        alert("buy_outcome_unknown", { camp, hash: error.hash ?? "" });
        return { camp, result: "skipped", reason: "buy_outcome_unknown" };
      }
      if (error instanceof NotDueError) {
        return { camp, result: "skipped", reason: "already_bought" };
      }
      if (error instanceof PriceAboveNavError && state.kind === "dip") {
        return { camp, result: "skipped", reason: "no_dip" };
      }
      if (error instanceof PriceAboveNavError) {
        alert("price_above_nav", { camp, price: Number(error.price) });
        return { camp, result: "skipped", reason: "price_above_nav" };
      }
      if (alreadyBought(error)) return { camp, result: "skipped", reason: "already_bought" };
      alert("buy_failed", {
        camp,
        code: error instanceof SimulationError ? (error.contractCode ?? 0) : 0,
        error: errorKind(error),
      });
      return { camp, result: "skipped", reason: "buy_failed" };
    }
  }

  const record: DecisionRecord = {
    v: RECORD_VERSION,
    network: cfg.network,
    camp,
    ledger,
    kind: state.kind,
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
  try {
    const refused = o.log.accepts(signed, o.agent.publicKey, ledger);
    if (refused === null) o.log.append(signed);
    else alert("record_refused", { camp, reason: refused });
  } catch {
    // A buy that landed is reported as bought even if its record cannot be written.
    alert("record_refused", { camp, reason: "log_write" });
  }
  return hash === null
    ? { camp, result: "waited", kind: state.kind, record: signed }
    : { camp, result: "bought", kind: state.kind, record: signed, hash };
}

/** Model decisions recorded after `since`; `null` when the log could not be read. */
function modelCalls(history: SignedRecord[] | null, since: number): number | null {
  if (history === null) return null;
  return history.filter((h) => h.record.decider === "model" && h.record.ledger > since).length;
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
  const grace = state.kind === "dip" ? 0 : graceOf(state.keeper.period);
  const rule = ruleDecision(cause, state.cap, waiting, grace);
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
  reference: NavView | null,
  history: SignedRecord[],
  capQuote: Quote,
  poolReserves: bigint[],
  index: number,
  alert: (event: string, detail: Record<string, string | number>) => void,
  onModelCall: () => void,
): Promise<Decision> {
  if (r.path === "rule" || o.anthropic === null) {
    return byRule(r.path === "rule" ? r.cause : "no_model_configured", state, waiting, null);
  }
  if (reference === null) throw new Error("no reference price for the model");
  const data = deciderData(o, state, waiting, reference, history, capQuote, poolReserves, index);
  onModelCall();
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
  // The cap is never under the kind's smallest buy (`readCamp`).
  const least = leastBuy(state.kind);
  return {
    action: a.action,
    amount: a.action === "buy" ? markedAmount(state.kind, a.amount < least ? least : a.amount) : 0n,
    decider: "model",
    cause: null,
    reason: a.reasonCode,
    note: a.note,
    recheck: a.recheckAfterHours,
    response: result.response,
  };
}

/** Step 7 for one camp of this run. */
async function buy(
  o: KeeperOptions,
  state: CampState,
  amount: bigint,
  limit: bigint | undefined,
): Promise<SorobanResult> {
  const buyer = {
    chain: o.chain,
    feePayer: o.feePayer,
    config: campConfigOf(o.cfg),
    agent: o.agent,
    navLimit: limit,
  };
  // The camp's buys are read again before each try and before it is sent: another instance of
  // this keeper may have made this buy since, and the plan may have room for a second one.
  // The transaction's sequence number was read before the last of these checks, so no answer
  // from an older ledger than the newest one seen by then may stand for the camp's buys.
  const confirmDue = async () => {
    const since = o.chain.newestLedger;
    const ledger = Math.max(await latestLedger(o.chain), since);
    const { due } = await readDue(o.chain, o.cfg, state.camp, state.keeper, ledger, since);
    if (!("kind" in due) || due.kind !== state.kind || amount > due.most) throw new NotDueError();
  };
  return submitBuy(buyer, state.camp, state.keeper, amount, undefined, confirmDue);
}

/** The buy was made by someone else since the decision; nothing was sent. */
export class NotDueError extends Error {
  constructor() {
    super("this buy of the plan is already made");
    this.name = "NotDueError";
  }
}

/** What a keeper buy needs besides the camp and the amount. */
export interface Buyer {
  chain: Chain;
  feePayer: FeePayer;
  config: CampConfig;
  agent: MlDsaKeyPair;
  /**
   * The most a bond may cost against its value, in USDC with 7 decimals:
   * {@link dipLimit} for a dip buy, else {@link navLimit} on mainnet.
   */
  navLimit?: bigint | undefined;
}

/**
 * The most a buy may pay for a bond on mainnet: the fund's NAV plus
 * `NAV_PREMIUM_BPS`. Null when there is no NAV or it is stale or ahead of
 * the clock; nothing is bought then, and the USDC waits in the camp.
 */
export function navLimit(reference: NavView | null): bigint | null {
  const nav = freshNav(reference);
  return nav === null ? null : (nav * (10_000n + NAV_PREMIUM_BPS)) / 10_000n;
}

function freshNav(reference: NavView | null): bigint | null {
  if (reference === null || reference.nav === null || reference.age_seconds === null) return null;
  if (reference.nav <= 0) return null;
  if (reference.age_seconds < 0 || reference.age_seconds > NAV_MAX_AGE) return null;
  return BigInt(reference.nav);
}

/**
 * The most a dip buy may pay for a bond, pool fee included: the bond's value
 * less `DIP_BPS`. The value is the fresh NAV on mainnet; on testnet it is
 * the practice pool's target price, the one the rebalancer moves the pool
 * to. Null when there is no such value; nothing is bought on a dip then.
 */
export function dipLimit(
  reference: NavView | null,
  network: NetworkConfig["network"],
): bigint | null {
  const value =
    network === "mainnet"
      ? freshNav(reference)
      : reference?.reference_source === "testnet_rebalancer_target"
        ? BigInt(reference.reference_price)
        : null;
  return value === null || value <= 0n ? null : (value * (10_000n - DIP_BPS)) / 10_000n;
}

/** The pool price rose over the limit ({@link Buyer.navLimit}) between the decision and the signature; nothing was signed. */
export class PriceAboveNavError extends Error {
  constructor(readonly price: bigint) {
    super("the pool price is above the NAV limit");
    this.name = "PriceAboveNavError";
  }
}

/**
 * The swap guard refused a second swap of the camp in one ledger: another
 * instance of this keeper bought first (two run for a moment during a
 * redeploy). Seen in simulation or on a transaction that landed and failed.
 * An RPC that omits the diagnostic events of a failed transaction hides the
 * code: before a second try the camp's buys are read again, which finds
 * the other instance's buy ({@link NotDueError}).
 */
function alreadyBought(error: unknown): boolean {
  if (error instanceof SimulationError) return error.contractCode === SWAP_IN_LEDGER;
  return error instanceof TransactionFailedError && error.contractCodes.includes(SWAP_IN_LEDGER);
}

/**
 * A keeper buy of `amount` USDC base units for `camp`, signed by the agent
 * key under the pass's buy and pay rules, with
 * `out_min = max(guard floor, NAV floor, quote x 0.995)`; the NAV floor
 * applies with a `navLimit`, and a quote below it throws
 * {@link PriceAboveNavError} before anything is signed. `confirmDue` throws
 * when the buy is no longer due. It runs before each try, to save the work,
 * and again when the transaction is ready to be sent: only there does the
 * local fee account's sequence number keep a second instance's buy out
 * (`fee-payer/local.ts`). A second attempt, on
 * a fresh quote and a fresh signature, follows only a failure that proves
 * nothing was bought; `onRetry` hears that first failure. It does not follow
 * a transaction that landed and failed when the plan has room for two buys:
 * that signature is public, was not used up and stays valid for about a
 * minute, so anyone could send it as a second buy beside the new one. An
 * {@link OutcomeUnknownError} is thrown at once: a buy that may have landed
 * is never signed again. So is the guard's `SwapInLedger`: the camp has
 * bought, and a try in the next ledger could buy twice.
 * Returns the landed transaction with the `out_min` it was signed with.
 */
export async function submitBuy(
  b: Buyer,
  camp: string,
  keeper: Pick<KeeperInfo, "buy_rule" | "pay_rule" | "max_price"> &
    Partial<Pick<KeeperInfo, "buys">>,
  amount: bigint,
  onRetry: (error: unknown) => void = () => undefined,
  confirmDue: () => Promise<void> = () => Promise.resolve(),
): Promise<SorobanResult & { outMin: bigint }> {
  const rules = { buy: keeper.buy_rule, pay: keeper.pay_rule };
  for (let attempt = 1; ; attempt++) {
    const q = await quote(b.chain, b.config, amount, keeper.max_price);
    const fromQuote = (q.out * (10_000n - QUOTE_SLIPPAGE_BPS)) / 10_000n;
    const navFloor = b.navLimit === undefined ? 0n : minOutFloor(amount, b.navLimit);
    if (q.out < navFloor) throw new PriceAboveNavError(q.price);
    const floor = navFloor > q.guardFloor ? navFloor : q.guardFloor;
    const outMin = fromQuote > floor ? fromQuote : floor;
    await confirmDue();
    try {
      const result = await b.feePayer.submit(
        b.chain,
        calls.swap(b.config, camp, b.config.usdcIdx, b.config.ustryIdx, amount, outMin),
        camp,
        agentSigner(b.chain, b.config, b.agent, rules),
        confirmDue,
      );
      return { ...result, outMin };
    } catch (error) {
      if (error instanceof OutcomeUnknownError || error instanceof NotDueError) throw error;
      if (alreadyBought(error) || attempt >= 2) throw error;
      // Without `buys` the plan may have two.
      if (error instanceof TransactionFailedError && keeper.buys !== 1) throw error;
      onRetry(error);
      // A footprint miss means the pool changed in the simulated ledger: the
      // next simulation waits for a later ledger (Chain.simulateSettled).
      if (error instanceof TransactionFailedError && error.footprintMiss) {
        await b.chain.nextLedger();
      }
    }
  }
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
      amount: Number(state.keeper.amount),
      buys: state.keeper.buys,
      period_days: state.keeper.period / LEDGERS_PER_DAY,
      buy_kind: state.kind,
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
      kind: BuyKind;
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
 * Testnet only: it does not apply the NAV limit of a mainnet buy.
 */
export async function previewDecision(o: KeeperOptions, camp: string): Promise<Preview> {
  const { chain, cfg } = o;
  if (cfg.network !== "testnet") throw new Error("a decision preview runs on testnet only");
  const ledger = await latestLedger(chain);
  const state = await readCamp(chain, cfg, camp, ledger);
  if ("skip" in state) return { camp, result: "skipped", reason: state.skip };
  const waiting = await waitingFor(chain, cfg, state, new LedgerClock(chain));
  const problem = await poolProblem(chain, cfg);
  if (problem !== null) return { camp, result: "skipped", reason: problem };
  const capQuote = await quote(chain, cfg, state.cap, state.keeper.max_price);
  const reference = await o.reference();
  if (state.kind === "dip") {
    const dip = dipLimit(reference, cfg.network);
    if (dip === null) return { camp, result: "skipped", reason: "nav_stale" };
    if (capQuote.out < minOutFloor(state.cap, dip))
      return { camp, result: "skipped", reason: "no_dip" };
  }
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
    deadline: deadlineOf(state.keeper.period),
    modelCallsInWindow: modelCalls(history, ledger - state.keeper.period),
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
    reference,
    history ?? [],
    capQuote,
    await reserves(chain, cfg),
    0,
    o.alert ?? (() => undefined),
    () => o.onModelCall?.(),
  );
  return {
    camp,
    result: "decided",
    kind: state.kind,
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
