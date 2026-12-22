/**
 * The two practice routes that run the keeper for one camp, the two that
 * move the practice pool, and the health route. Both keeper routes take the same path: the per-IP limit of
 * `http.ts` applies first, then a bound on waiting jobs, then the camp must
 * be one the factory made (`is_vault`), and the work runs in the service's
 * one serial queue (the fee account's sequence is shared). They differ only
 * in who decides:
 *
 *   POST /api/practice/run-keeper   { camp }  the keeper as on every run (model or rule)
 *   POST /api/practice/buy-by-rule  { camp }  the fixed rule now (`practice_request`), never the model
 *
 * `buy-by-rule` is accepted only when the camp's latest decision record is
 * a model `wait` that a `run-keeper` request from the same client address
 * wrote ({@link ModelWaits}; 409 `no_model_wait` otherwise): it is the judge
 * path's answer to that wait (SPEC 5.4 step 4), not a way for a stranger to
 * make the whole cap be bought after the model chose to hold back. A wait
 * written by the loop or by another address's request is never handed over.
 * Records live on the instance's disk, so after a restart the route refuses
 * until the keeper has asked the model again.
 *
 * Model calls: each client address may spend at most a share of the day's
 * model budget ({@link ModelBudget}); past it, its runs are decided by the
 * fixed rule. Today no model key is set and every run is the fixed rule.
 *
 * The pool routes send real swaps, so they share the bound on waiting jobs
 * and the queue:
 *
 *   POST /api/practice/rebalance  the practice pool back to its target
 *   POST /api/practice/dip        the pool under its target, for a dip buy
 *
 * Alternating them would trade on every call, so the whole service makes at
 * most one dip per {@link DIP_EVERY_MS}; until then 429 `dip_wait` with
 * `nextAt` (Unix ms) and a Retry-After header. A dip that traded nothing or
 * failed does not count.
 *
 * Both keeper routes reply `{ rebalanced, outcomes, model }`; the web app reads `outcomes`.
 * Refusals: 400 `camp`, 404 `not_a_camp`, 409 `no_model_wait`, 429
 * `rate_limited` (http.ts), 503 `busy` when {@link MAX_WAITING_JOBS} jobs
 * are already waiting.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { TransactionFailedError } from "@bondfire/core/entry";
import type { FastifyInstance, FastifyReply } from "fastify";

export type KeeperMode = "keeper" | "rule";

/** Jobs of the keeper and pool routes that may wait at once, the running one included. */
export const MAX_WAITING_JOBS = 4;
/** The practice pool is pushed under its target at most this often, for all visitors together. */
export const DIP_EVERY_MS = 5 * 60_000;

export interface KeeperRouteDeps {
  /** Whether `camp` was made by this network's factory (`is_vault`). */
  knownCamp: (camp: string) => Promise<boolean>;
  /** Whether the camp's latest decision record is a model `wait` that `ip`'s run-keeper request wrote. */
  modelWaited: (camp: string, ip: string) => boolean;
  /** The service's one queue for work that signs with the shared fee account. */
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  /** Rebalance, then one keeper run for `camp` asked by `ip`; resolves to the route's reply. */
  run: (camp: string, mode: KeeperMode, ip: string) => Promise<unknown>;
  /** Moves the practice pool back to its target; resolves to the route's reply. */
  rebalance: () => Promise<unknown>;
  /** Pushes the practice pool under its target; `traded` is false when it already was. */
  dip: () => Promise<{ traded: boolean; reply: unknown }>;
  /** The `/healthz` fields that are not about the keeper routes. */
  health: () => Record<string, unknown>;
  /** Unix ms of the next in-process keeper loop run. */
  nextRunAt: () => number;
  now?: () => number;
}

/**
 * The git commit the service was built from, for /healthz: Render sets
 * RENDER_GIT_COMMIT on every deploy. Anything but a full commit hash is
 * reported as null, so a reader can link the value to the repository.
 */
export function deployedCommit(env: Record<string, string | undefined>): string | null {
  const commit = env["RENDER_GIT_COMMIT"]?.trim().toLowerCase();
  return commit !== undefined && /^[0-9a-f]{40}$/.test(commit) ? commit : null;
}

/** A contract address with a valid checksum (a bad one would fail later as a 500). */
export const isCamp = (v: unknown): v is string =>
  typeof v === "string" && /^C[A-Z2-7]{55}$/.test(v) && StrKey.isValidContract(v);

export function keeperRoutes(app: FastifyInstance, deps: KeeperRouteDeps): void {
  app.get("/healthz", () => ({ ...deps.health(), nextRunAt: deps.nextRunAt(), buyByRule: true }));

  const job = async (camp: string, mode: KeeperMode, ip: string, reply: FastifyReply) => {
    if (!(await deps.knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
    if (mode === "rule" && !deps.modelWaited(camp, ip)) {
      return reply.code(409).send({ error: "no_model_wait" });
    }
    return deps.serial(() => deps.run(camp, mode, ip));
  };
  let waiting = 0;
  /** `work` as one of at most {@link MAX_WAITING_JOBS} jobs, else 503. */
  const bounded = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    if (waiting >= MAX_WAITING_JOBS) return reply.code(503).send({ error: "busy" });
    waiting++;
    try {
      return await work();
    } finally {
      waiting--;
    }
  };
  const route = (path: string, mode: KeeperMode) =>
    app.post(path, async (req, reply) => {
      const camp = (req.body as { camp?: unknown } | null)?.camp;
      if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
      return bounded(reply, () => job(camp, mode, req.ip, reply));
    });
  route("/api/practice/run-keeper", "keeper");
  route("/api/practice/buy-by-rule", "rule");

  app.post("/api/practice/rebalance", (_req, reply) =>
    bounded(reply, () => deps.serial(deps.rebalance)),
  );

  const now = deps.now ?? Date.now;
  let nextDipAt = 0;
  app.post("/api/practice/dip", (_req, reply) =>
    bounded(reply, async () => {
      const at = now();
      if (at < nextDipAt) {
        void reply.header("Retry-After", String(Math.ceil((nextDipAt - at) / 1000)));
        return reply.code(429).send({ error: "dip_wait", nextAt: nextDipAt });
      }
      // Taken before the work, so dips asked for at once do not queue behind each other.
      nextDipAt = at + DIP_EVERY_MS;
      let traded = false;
      try {
        const dip = await deps.serial(deps.dip);
        traded = dip.traded;
        return dip.reply;
      } finally {
        if (!traded) nextDipAt = 0;
      }
    }),
  );
}

/**
 * The keeper-option fields a route mode sets: rule mode gets no model
 * client and `ruleNow`, so the model can never be asked.
 */
export function modeOptions<A>(
  mode: KeeperMode,
  anthropic: A | null,
): { anthropic: A | null; ruleNow?: true } {
  return mode === "rule" ? { anthropic: null, ruleNow: true } : { anthropic };
}

/**
 * The day's model calls (UTC day) and each client address's share of them,
 * so one visitor cannot spend the whole budget for everyone. A run that
 * may not ask the model is decided by the fixed rule.
 */
export class ModelBudget {
  private day = "";
  private used = 0;
  private byIp = new Map<string, number>();

  constructor(
    readonly daily: number,
    readonly perIp: number = Math.max(1, Math.floor(daily / 10)),
    private readonly now: () => number = Date.now,
  ) {}

  private roll(): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.used = 0;
      this.byIp.clear();
    }
  }

  /** Calls left today for everyone. */
  left(): number {
    this.roll();
    return Math.max(0, this.daily - this.used);
  }

  /** Whether a run asked by `ip` (null: the service's own loop) may ask the model. */
  mayAsk(ip: string | null): boolean {
    if (this.left() === 0) return false;
    return ip === null || (this.byIp.get(ip) ?? 0) < this.perIp;
  }

  /** Counts one model request, against `ip`'s share too when a client asked for the run. */
  record(ip: string | null): void {
    this.roll();
    this.used++;
    if (ip !== null) this.byIp.set(ip, (this.byIp.get(ip) ?? 0) + 1);
  }
}

/** A camp's decision records as {@link ModelWaits} sees them. */
export interface LatestRecord {
  /** How many records the camp has (records are only ever appended). */
  count: number;
  /** Whether the latest one is the model choosing to wait. */
  modelWait: boolean;
}

/**
 * Which client address owns each camp's latest model `wait`: only the
 * address whose own `run-keeper` request wrote that record. A request that
 * writes no record leaves the owner as it was; any later record (a buy, the
 * loop's own decision, a rule run) ends it, since it is no longer the latest.
 */
export class ModelWaits {
  private owners = new Map<string, { ip: string; count: number }>();

  constructor(private readonly latest: (camp: string) => LatestRecord) {}

  /** Runs one keeper request for `camp` and records who asked when it wrote a model wait. */
  async track<T>(camp: string, mode: KeeperMode, ip: string, run: () => Promise<T>): Promise<T> {
    const before = this.latest(camp).count;
    try {
      return await run();
    } finally {
      const after = this.latest(camp);
      if (mode === "keeper" && after.modelWait && after.count > before) {
        this.owners.set(camp, { ip, count: after.count });
      }
    }
  }

  /** Whether the camp's latest record is a model wait written by `ip`'s own request. */
  allows(camp: string, ip: string): boolean {
    const owner = this.owners.get(camp);
    if (owner?.ip !== ip) return false;
    const now = this.latest(camp);
    return now.modelWait && now.count === owner.count;
  }
}

export interface KeeperRunDeps<O> {
  /** Moves a pool above its target back; one under it is a dip, left for the keeper to see. */
  rebalance: () => Promise<unknown>;
  runKeeper: (options: O) => Promise<unknown[]>;
  /** The keeper options for one camp in `mode`, asked by `ip` (built with {@link modeOptions}). */
  options: (camp: string, mode: KeeperMode, ip: string) => O;
  /** A model is configured and `ip` may still ask it today. */
  modelAvailable: (ip: string) => boolean;
  /** A rebalance that failed for good (the run goes on without it). */
  onRebalanceError?: (error: unknown) => void;
}

/**
 * The routes' `run`: rebalance, one keeper run for the camp, and the reply.
 * As in the loop, a rebalance that ended FAILED on chain changed nothing but
 * its fee and is tried once more; one that still fails leaves `rebalanced`
 * null and the keeper runs anyway, since the pass's price ceiling still
 * bounds the buy.
 */
export function keeperRun<O>(deps: KeeperRunDeps<O>) {
  return async (camp: string, mode: KeeperMode, ip: string) => {
    let rebalanced: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        rebalanced = await deps.rebalance();
        break;
      } catch (error) {
        if (attempt === 0 && error instanceof TransactionFailedError) continue;
        deps.onRebalanceError?.(error);
        break;
      }
    }
    const model = mode === "keeper" && deps.modelAvailable(ip) ? "available" : "fixed rule";
    const outcomes = await deps.runKeeper(deps.options(camp, mode, ip));
    return { rebalanced, outcomes, model };
  };
}
