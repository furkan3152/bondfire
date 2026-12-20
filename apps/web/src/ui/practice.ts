/**
 * Replies of the testnet practice service (packages/practice) that the
 * keeper's pass sheet reads, checked before use.
 */
import type { T } from "./strings.ts";

/** One camp's result of a keeper run (packages/keeper outcome). */
export interface PracticeOutcome {
  camp: string;
  result: "skipped" | "waited" | "bought";
  reason?: string;
  hash?: string;
  record?: {
    record: { amount: string; decider: string; cause: string | null; note: string | null };
  };
}

export type KeeperRoute = "run-keeper" | "buy-by-rule";

/** The outcomes of a keeper route; any other reply is an error, not an empty run. */
export function readOutcomes(route: KeeperRoute, body: unknown): PracticeOutcome[] {
  const outcomes =
    typeof body === "object" && body !== null && "outcomes" in body ? body.outcomes : undefined;
  if (!Array.isArray(outcomes)) throw new PracticeFailure(route, "unreadable");
  return outcomes as PracticeOutcome[];
}

/** One request of the rogue keeper (packages/practice rogue.ts). */
export interface RogueLine {
  name: string;
  code: number | null;
  outcome: "refused" | "refused_other" | "not_refused" | "not_run";
}

const ROGUE_OUTCOMES = new Set(["refused", "refused_other", "not_refused", "not_run"]);

/** The rogue keeper's results; any other reply is an error, not an empty list. */
export function readRogue(body: unknown): RogueLine[] {
  const results =
    typeof body === "object" && body !== null && "results" in body ? body.results : undefined;
  const ok =
    Array.isArray(results) &&
    results.every(
      (r: unknown) =>
        typeof r === "object" &&
        r !== null &&
        "name" in r &&
        typeof r.name === "string" &&
        "outcome" in r &&
        typeof r.outcome === "string" &&
        ROGUE_OUTCOMES.has(r.outcome) &&
        (!("code" in r) || r.code === null || typeof r.code === "number"),
    );
  if (!ok) throw new PracticeFailure("rogue", "unreadable");
  return (results as RogueLine[]).map((r) => ({ ...r, code: r.code ?? null }));
}

/** Whether the service offers `Buy by rule now` (`buyByRule: true` on /healthz). */
export function offersBuyByRule(health: unknown): boolean {
  return typeof health === "object" && health !== null && "buyByRule" in health
    ? health.buyByRule === true
    : false;
}

/** `Buy by rule now` follows only a normal run in which the model chose to wait. */
export function modelChoseToWait(
  route: KeeperRoute,
  outcomes: readonly PracticeOutcome[],
): boolean {
  return (
    route === "run-keeper" &&
    outcomes.some((o) => o.result === "waited" && o.record?.record.decider === "model")
  );
}

/** A refusal of a practice route: its HTTP status and the service's `error` code, if any. */
export class PracticeRefusal extends Error {
  constructor(
    readonly route: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`practice ${route}: ${String(status)}${code === null ? "" : ` ${code}`}`);
    this.name = "PracticeRefusal";
  }
}

/**
 * A practice request whose result is not known: the service could not be
 * reached, or its reply could not be read. Either way the run may have happened.
 */
export class PracticeFailure extends Error {
  constructor(
    readonly route: string,
    readonly kind: "unreachable" | "unreadable",
  ) {
    super(`practice ${route}: ${kind}`);
    this.name = "PracticeFailure";
  }
}

/** Reads the `{ error }` code of a refused reply; anything else is no code. */
export function refusalCode(body: unknown): string | null {
  return typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
    ? body.error
    : null;
}

/**
 * The sentence a failed practice request shows, never a raw code: a known
 * refusal by its code, a 429 as the rate limit, any other 4xx as refused
 * before a run, and a 5xx, an unknown reply or no reply as a failure whose
 * result is not known (a 500 can come after a buy was submitted).
 */
export function practiceErrorText(e: PracticeRefusal | PracticeFailure, t: T): string {
  if (e instanceof PracticeFailure) {
    return e.kind === "unreachable" ? t.practiceUnreachable : t.practiceUnreadable;
  }
  const byCode = e.code === null ? undefined : t.practiceErrors[e.code];
  if (byCode !== undefined) return byCode;
  if (e.status === 429) return t.practiceErrors["rate_limited"] ?? t.practiceRefused;
  if (e.status >= 400 && e.status < 500) return t.practiceRefused;
  return t.practiceFailed;
}
