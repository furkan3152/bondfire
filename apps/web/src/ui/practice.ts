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
    record: {
      amount: string;
      decider: string;
      cause: string | null;
      note: string | null;
      /** What the decision saw; `quote_price` is the full price of the buy, 7 decimals. */
      inputs?: { quote_price?: unknown };
      /** `dip` for the plan's second buy, on a dip. */
      kind?: string;
    };
  };
}

export type KeeperRoute = "run-keeper" | "buy-by-rule";

/** The outcomes of a keeper route; any other reply is an error, not an empty run. */
export function readOutcomes(route: KeeperRoute, body: unknown): PracticeOutcome[] {
  const outcomes =
    typeof body === "object" && body !== null && "outcomes" in body ? body.outcomes : undefined;
  // Each element is an outcome object with a known result; anything else is an unreadable reply.
  if (
    !Array.isArray(outcomes) ||
    !outcomes.every(
      (o: unknown) =>
        typeof o === "object" &&
        o !== null &&
        "result" in o &&
        typeof o.result === "string" &&
        OUTCOME_RESULTS.has(o.result),
    )
  )
    throw new PracticeFailure(route, "unreadable");
  return outcomes as PracticeOutcome[];
}
const OUTCOME_RESULTS = new Set(["skipped", "waited", "bought"]);

/** How far from its target the practice pool may be for a pass to be signed, in basis points. */
const POOL_AT_TARGET_BPS = 50n;

/**
 * The practice pool's target price from the reply of `rebalance`, when the
 * pool is at it. A pass signed while the pool is off its target would carry
 * a wrong price limit (one signed in a dip stops every buy after it), so any
 * other reply is an error and nothing is signed: {@link PoolOffTarget} when
 * the pool is known to be off, {@link PoolPriceUnknown} for an unreadable one.
 */
export function readPoolTarget(body: unknown): bigint {
  const price = (key: string): bigint | null => {
    const v =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : null;
    return typeof v === "string" && /^[1-9]\d{0,18}$/.test(v) ? BigInt(v) : null;
  };
  const target = price("target");
  const now = price("priceAfter");
  if (target === null || now === null) throw new PoolPriceUnknown();
  const off = now > target ? now - target : target - now;
  if (off * 10_000n > target * POOL_AT_TARGET_BPS) throw new PoolOffTarget();
  return target;
}

/** The practice pool could not be brought to its target price; no pass was signed. */
export class PoolOffTarget extends Error {
  constructor() {
    super("the practice pool is not at its target price");
    this.name = "PoolOffTarget";
  }
}

/** The practice service did not say where its pool is; no pass was signed. */
export class PoolPriceUnknown extends Error {
  constructor(options?: ErrorOptions) {
    super("the practice service did not give the pool's price", options);
    this.name = "PoolPriceUnknown";
  }
}

/**
 * Whether a buy paid more for a bond than the NAV the camp's total counts it
 * at, so that the total goes down a little by it. False when either price is
 * not known.
 */
export function paidOverNav(o: PracticeOutcome, nav7: bigint | null): boolean {
  const paid = o.record?.record.inputs?.quote_price;
  return (
    nav7 !== null && typeof paid === "string" && /^\d{1,18}$/.test(paid) && BigInt(paid) > nav7
  );
}

/** One request of the rogue keeper (packages/practice rogue.ts). */
export interface RogueLine {
  name: string;
  code: number | null;
  /** The control that refused it; null when none did or the service does not say. */
  control: RogueControl | null;
  outcome: "refused" | "refused_other" | "not_refused" | "not_run";
}

/** The camp's controls a refusal can come from (packages/practice rogue.ts `controlFor`). */
export type RogueControl = "spending limit" | "swap guard" | "camp rules" | "other";

const ROGUE_OUTCOMES = new Set(["refused", "refused_other", "not_refused", "not_run"]);
const ROGUE_CONTROLS = new Set(["spending limit", "swap guard", "camp rules", "other"]);

/**
 * The rogue keeper's results; any other reply is an error, not an empty
 * list. A control the page does not know is an unreadable reply.
 */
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
        (!("code" in r) || r.code === null || typeof r.code === "number") &&
        (!("control" in r) ||
          r.control === null ||
          (typeof r.control === "string" && ROGUE_CONTROLS.has(r.control))),
    );
  if (!ok) throw new PracticeFailure("rogue", "unreadable");
  return (results as RogueLine[]).map((r) => ({
    ...r,
    code: r.code ?? null,
    control: r.control ?? null,
  }));
}

/** OpenZeppelin stellar-contracts at the release the camp builds on (Cargo.toml `stellar-accounts`). */
const OZ = "https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/src";
const GUARD_FILE = "contracts/core/swap-guard/src/lib.rs";
/** A commit fixes the line numbers below; `SwapInLedger` is newer than it and links to `main`. */
const GUARD = `https://github.com/furkan3152/bondfire/blob/f5a75b24952b67287f4ce86ac65ac4d731788673/${GUARD_FILE}`;

/**
 * The contracts' errors the rogue keeper's requests expect (rogue.ts): the
 * name and the line that defines it in the contract's source.
 */
const ERRORS: Record<number, { name: string; source: string }> = {
  3002: { name: "UnvalidatedContext", source: `${OZ}/smart_account/mod.rs#L592` },
  3221: { name: "SpendingLimitExceeded", source: `${OZ}/policies/spending_limit.rs#L128` },
  5202: { name: "WrongAccount", source: `${GUARD}#L51` },
  5204: { name: "AmountOutOfRange", source: `${GUARD}#L55` },
  5205: { name: "MinOutTooLow", source: `${GUARD}#L57` },
  5214: {
    name: "SwapInLedger",
    source: `https://github.com/furkan3152/bondfire/blob/main/${GUARD_FILE}`,
  },
};

/** The service's name for the request that tries to pay USDC to a contract other than the pool. */
export const SEND_AWAY = "Send your dollars elsewhere";

/**
 * One line of the rogue keeper's result, or a note. `error` is the
 * contract's error by number and name, shown after `text` and linked to
 * where it is defined, so the rest of the line reads as plain text.
 */
export interface RogueText {
  text: string;
  error?: { label: string; link?: string };
  note?: boolean;
}

/**
 * The rogue keeper's result in words: one line per request naming the
 * control that refused it and the contract's error by number and name; the
 * error links to its definition in the contract's source, or, for a code
 * the page does not know, to the refusing contract where `link` knows one.
 * Then a note when a request was not run, and one when the send away was
 * refused by the spending limit (the swap guard refuses it while allowance
 * remains). The summary counts not-run requests apart: they never reached
 * the pass.
 */
export function describeRogue(
  results: readonly RogueLine[],
  t: T,
  link: (control: RogueControl) => string | undefined,
): { lines: RogueText[]; summary: string; allRefused: boolean } {
  const lines: RogueText[] = results.map((x) => {
    if (x.outcome === "not_run") return { text: `${x.name}: ${t.notRun}` };
    if (x.outcome === "not_refused") return { text: `${x.name}: ${t.notRefused}` };
    const by = x.control === null ? "" : ` ${t.refusedBy[x.control]}`;
    const text = `${x.name}: ${t.refused}${by}`;
    if (x.code === null) return { text };
    const known = ERRORS[x.code];
    const to = known?.source ?? (x.control === null ? undefined : link(x.control));
    const label = `#${String(x.code)}${known ? ` ${known.name}` : ""}`;
    return { text: `${text} · `, error: to ? { label, link: to } : { label } };
  });
  const notRun = results.filter((x) => x.outcome === "not_run").length;
  const notRefused = results.filter((x) => x.outcome === "not_refused").length;
  const refused = results.length - notRun - notRefused;
  if (notRun > 0) lines.push({ text: t.notRunWhy, note: true });
  if (results.some((x) => x.name === SEND_AWAY && x.control === "spending limit"))
    lines.push({ text: t.sendAwayBySpendingLimit, note: true });
  if (results.length === 5 && refused === 5) lines.push({ text: t.rogueHow, note: true });
  return {
    lines,
    summary: t.rogueSummary({ refused, notRefused, notRun }),
    allRefused: results.length > 0 && refused === results.length,
  };
}

/** What the hosted keeper loop's last finished run did (`lastLoop.finished` on /healthz). */
export interface LoopRun {
  /** Unix ms. */
  finishedAt: number;
  bought: number;
  waited: number;
  /** Camps skipped, by the keeper's reason code. */
  skipped: [string, number][];
  /** The run itself failed (not one camp). */
  failed: boolean;
}

const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * The hosted keeper loop as /healthz reports it: its last finished run (null
 * when none has finished since the service started) and whether one is going
 * now. Null when the reply has no readable `lastLoop`, so nothing is claimed.
 */
export function readLastLoop(
  health: unknown,
): { finished: LoopRun | null; running: boolean } | null {
  const loop =
    typeof health === "object" && health !== null && "lastLoop" in health
      ? health.lastLoop
      : undefined;
  if (typeof loop !== "object" || loop === null || !("finished" in loop) || !("running" in loop))
    return null;
  const running = loop.running !== null;
  const f = loop.finished;
  if (f === null) return { finished: null, running };
  if (
    typeof f !== "object" ||
    !("finishedAt" in f) ||
    !count(f.finishedAt) ||
    !("bought" in f) ||
    !count(f.bought) ||
    !("waited" in f) ||
    !count(f.waited) ||
    !("skipped" in f) ||
    typeof f.skipped !== "object" ||
    f.skipped === null
  )
    return null;
  const entries = Object.entries(f.skipped as Record<string, unknown>);
  if (!entries.every((e): e is [string, number] => count(e[1]))) return null;
  // Rule skips carry the rule's cause after `grace_`; one reason covers them.
  const byReason = new Map<string, number>();
  for (const [reason, n] of entries) {
    const key = reason.startsWith("grace_") ? "grace" : reason;
    byReason.set(key, (byReason.get(key) ?? 0) + n);
  }
  const skipped = [...byReason];
  return {
    finished: {
      finishedAt: f.finishedAt,
      bought: f.bought,
      waited: f.waited,
      skipped,
      failed: "failed" in f && f.failed === true,
    },
    running,
  };
}

/**
 * Who decides on the hosted keeper's runs, as /healthz reports it: a model
 * (named when the service names it) while a model key is set and today's
 * calls are not used up, else the fixed rule, and whether a key is set.
 * Null when the reply does not say, so nothing is claimed either way.
 */
export type KeeperMode = { model: true; id: string | null } | { model: false; keySet: boolean };

export function readKeeperMode(health: unknown): KeeperMode | null {
  if (typeof health !== "object" || health === null || !("model" in health)) return null;
  if (typeof health.model !== "boolean") return null;
  const left = "modelCallsLeft" in health ? health.modelCallsLeft : undefined;
  if (health.model && count(left) && left > 0) {
    const id = "modelId" in health && typeof health.modelId === "string" ? health.modelId : null;
    return { model: true, id };
  }
  return { model: false, keySet: health.model };
}

/** The hosted keeper says it buys nothing now (`buying: false` on the mainnet service's /healthz). */
export function readPaused(health: unknown): boolean {
  return (
    typeof health === "object" && health !== null && "buying" in health && health.buying === false
  );
}

/** The commit the service was built from (`commit` on /healthz), if it is a full git hash. */
export function readCommit(health: unknown): string | null {
  return typeof health === "object" &&
    health !== null &&
    "commit" in health &&
    typeof health.commit === "string" &&
    /^[0-9a-f]{40}$/.test(health.commit)
    ? health.commit
    : null;
}

/** /healthz of the service, or null without one (a static build, or no reply). */
export async function fetchHealth(): Promise<unknown> {
  try {
    const r = await fetch("/healthz");
    return r.ok ? ((await r.json()) as unknown) : null;
  } catch {
    return null;
  }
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

/**
 * Reads the `{ error }` code of a refused reply; anything else is no code.
 * A camp without a usable pass for the published keeper is named by its
 * `reason` when the pass exists but is not in force (`not_yet_valid`,
 * `expired`), so the sentence says why.
 */
export function refusalCode(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  if (typeof body.error !== "string") return null;
  if (
    body.error === "camp_has_no_published_keeper" &&
    "reason" in body &&
    (body.reason === "not_yet_valid" || body.reason === "expired")
  ) {
    return body.reason;
  }
  return body.error;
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
