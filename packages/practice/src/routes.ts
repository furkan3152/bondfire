/**
 * The two practice routes that run the keeper for one camp, and the health
 * route. Both keeper routes take the same path: the per-IP limit of
 * `http.ts` applies first, then a bound on waiting jobs, then the camp must
 * be one the factory made (`is_vault`), and the work runs in the service's
 * one serial queue (the fee account's sequence is shared). They differ only
 * in who decides:
 *
 *   POST /api/practice/run-keeper   { camp }  the keeper as on every run (model or rule)
 *   POST /api/practice/buy-by-rule  { camp }  the fixed rule now (`practice_request`), never the model
 *
 * `buy-by-rule` is accepted only when the camp's latest decision record is
 * the model choosing to wait (409 `no_model_wait` otherwise): it is the
 * judge path's answer to that wait (SPEC 5.4 step 4), not a way to make the
 * whole cap be bought before the model has decided. Records live on the
 * instance's disk, so after a restart the route refuses until the keeper
 * has asked the model again.
 *
 * Both reply `{ rebalanced, outcomes, model }`; the web app reads `outcomes`.
 * Refusals: 400 `camp`, 404 `not_a_camp`, 409 `no_model_wait`, 429
 * `rate_limited` (http.ts), 503 `busy` when {@link MAX_WAITING_JOBS} jobs
 * are already waiting.
 */
import { StrKey } from "@stellar/stellar-sdk";
import type { FastifyInstance, FastifyReply } from "fastify";

export type KeeperMode = "keeper" | "rule";

/** Keeper-route jobs (from the `is_vault` read to the end of the run) that may wait at once. */
export const MAX_WAITING_JOBS = 4;

export interface KeeperRouteDeps {
  /** Whether `camp` was made by this network's factory (`is_vault`). */
  knownCamp: (camp: string) => Promise<boolean>;
  /** Whether the camp's latest decision record is a model `wait`. */
  modelWaited: (camp: string) => boolean;
  /** The service's one queue for work that signs with the shared fee account. */
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  /** Rebalance, then one keeper run for `camp`; resolves to the route's reply. */
  run: (camp: string, mode: KeeperMode) => Promise<unknown>;
  /** The `/healthz` fields that are not about the keeper routes. */
  health: () => Record<string, unknown>;
  /** Unix ms of the next in-process keeper loop run. */
  nextRunAt: () => number;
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

  const job = async (camp: string, mode: KeeperMode, reply: FastifyReply) => {
    if (!(await deps.knownCamp(camp))) return reply.code(404).send({ error: "not_a_camp" });
    if (mode === "rule" && !deps.modelWaited(camp)) {
      return reply.code(409).send({ error: "no_model_wait" });
    }
    return deps.serial(() => deps.run(camp, mode));
  };
  let waiting = 0;
  const route = (path: string, mode: KeeperMode) =>
    app.post(path, async (req, reply) => {
      const camp = (req.body as { camp?: unknown } | null)?.camp;
      if (!isCamp(camp)) return reply.code(400).send({ error: "camp" });
      if (waiting >= MAX_WAITING_JOBS) return reply.code(503).send({ error: "busy" });
      waiting++;
      try {
        return await job(camp, mode, reply);
      } finally {
        waiting--;
      }
    });
  route("/api/practice/run-keeper", "keeper");
  route("/api/practice/buy-by-rule", "rule");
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

export interface KeeperRunDeps<O> {
  rebalance: () => Promise<unknown>;
  runKeeper: (options: O) => Promise<unknown[]>;
  /** The keeper options for one camp in `mode` (built with {@link modeOptions}). */
  options: (camp: string, mode: KeeperMode) => O;
  /** A model is configured and today's budget is not spent. */
  modelAvailable: () => boolean;
}

/** The routes' `run`: rebalance, one keeper run for the camp, and the reply. */
export function keeperRun<O>(deps: KeeperRunDeps<O>) {
  return async (camp: string, mode: KeeperMode) => {
    const rebalanced = await deps.rebalance();
    const model = mode === "keeper" && deps.modelAvailable() ? "available" : "fixed rule";
    const outcomes = await deps.runKeeper(deps.options(camp, mode));
    return { rebalanced, outcomes, model };
  };
}
