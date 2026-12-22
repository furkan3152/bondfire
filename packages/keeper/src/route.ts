/**
 * Who decides for a camp this run, and what the fixed rule does
 * (SPEC 3.7, step 4 and "Rule path").
 */
import { MAX_MODEL_CALLS, MODEL_MIN_CAP } from "./constants.ts";

/** Why the fixed rule decided; stored in every rule record. */
export type RuleCause =
  | "no_model_configured"
  | "small_amount"
  | "deadline"
  | "model_timeout"
  | "model_invalid"
  | "log_unreachable"
  | "budget"
  /** Testnet only: the practice route `Buy by rule now` asked for the rule at once. */
  | "practice_request";

export interface RouteInput {
  modelConfigured: boolean;
  cap: bigint;
  waiting: number;
  /** Seconds after which the rule buys without the model (`deadlineOf` the plan's period). */
  deadline: number;
  /** `null` when the decision log could not be read. */
  modelCallsInWindow: number | null;
  tokenBudgetLeft: boolean;
  /** Unix seconds before which the last model answer asked not to re-check. */
  recheckAt: number | null;
  now: number;
}

export type Route =
  | { path: "rule"; cause: RuleCause }
  | { path: "model" }
  | { path: "skip"; reason: "recheck_pending" };

export function route(r: RouteInput): Route {
  if (!r.modelConfigured) return { path: "rule", cause: "no_model_configured" };
  if (r.cap < MODEL_MIN_CAP) return { path: "rule", cause: "small_amount" };
  if (r.waiting >= r.deadline) return { path: "rule", cause: "deadline" };
  if (r.modelCallsInWindow === null) return { path: "rule", cause: "log_unreachable" };
  if (r.modelCallsInWindow >= MAX_MODEL_CALLS || !r.tokenBudgetLeft) {
    return { path: "rule", cause: "budget" };
  }
  if (r.recheckAt !== null && r.now < r.recheckAt)
    return { path: "skip", reason: "recheck_pending" };
  return { path: "model" };
}

export type RuleDecision = { action: "buy"; amount: bigint } | { action: "skip"; reason: "grace" };

/**
 * The fixed rule. Without a model, for small amounts, at the deadline and
 * on a testnet practice request it buys the whole cap at once. When it stands
 * in for a model that failed or could not be asked, it waits out `grace`
 * seconds first so the model can decide on a later run. A dip buy has no
 * grace (0): the price is under the bond's value now, not on a later run.
 */
export function ruleDecision(
  cause: RuleCause,
  cap: bigint,
  waiting: number,
  grace: number,
): RuleDecision {
  const immediate =
    cause === "no_model_configured" ||
    cause === "small_amount" ||
    cause === "deadline" ||
    cause === "practice_request";
  if (!immediate && waiting < grace) return { action: "skip", reason: "grace" };
  return { action: "buy", amount: cap };
}
