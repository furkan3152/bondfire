/**
 * Replies of the testnet practice service (packages/practice) that the
 * keeper's pass sheet reads, checked before use.
 */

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
  if (!Array.isArray(outcomes)) throw new Error(`practice ${route}: unexpected reply`);
  return outcomes as PracticeOutcome[];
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
