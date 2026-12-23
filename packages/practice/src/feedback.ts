/**
 * The feedback form's route: `POST /api/feedback`. Answers go to a Postgres
 * table through a role that can only add rows (FEEDBACK_DATABASE_URL). No
 * address, camp or browser detail is stored, and no answer is ever logged.
 */
import type { FastifyInstance } from "fastify";
import postgres from "postgres";

/** Longest free-text answer and name, in characters; the form and the table use the same limits. */
export const TEXT_MAX = 2_000;
export const NAME_MAX = 80;
/** Answers kept in any one UTC day, so a script cannot fill the table. */
export const FEEDBACK_PER_DAY = 300;

export interface Feedback {
  site: "practice" | "mainnet";
  understood: "yes" | "partly" | "no" | null;
  stuck: string | null;
  wouldUse: "yes" | "maybe" | "no" | null;
  why: string | null;
  name: string | null;
  mayQuote: boolean;
}

export type SaveFeedback = (feedback: Feedback) => Promise<void>;

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null | undefined =>
  value === null || value === undefined ? null : allowed.find((a) => a === value);

/** Trimmed text, null when empty, undefined when it is not text or too long. */
const text = (value: unknown, max: number): string | null | undefined => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  // Postgres text cannot hold a NUL character.
  const trimmed = value.replaceAll("\0", "").trim();
  return trimmed.length > max ? undefined : trimmed || null;
};

/** The answers in a request body, or why they are not kept. */
export function readFeedback(body: unknown): Feedback | "invalid" | "empty" {
  if (typeof body !== "object" || body === null) return "invalid";
  const b = body as Record<string, unknown>;
  const site = oneOf(b["site"], ["practice", "mainnet"]);
  const understood = oneOf(b["understood"], ["yes", "partly", "no"]);
  const wouldUse = oneOf(b["wouldUse"], ["yes", "maybe", "no"]);
  const stuck = text(b["stuck"], TEXT_MAX);
  const why = text(b["why"], TEXT_MAX);
  const name = text(b["name"], NAME_MAX);
  if (
    site === undefined ||
    understood === undefined ||
    wouldUse === undefined ||
    stuck === undefined ||
    why === undefined ||
    name === undefined
  )
    return "invalid";
  if (understood === null && wouldUse === null && stuck === null && why === null) return "empty";
  return {
    site: site ?? "practice",
    understood,
    stuck,
    wouldUse,
    why,
    name,
    mayQuote: b["mayQuote"] === true,
  };
}

/** Saves to the `feedback` table; the connection closes when it has been idle for 20 seconds. */
export function feedbackTable(url: string, commit: string | null): SaveFeedback {
  const sql = postgres(url, {
    ssl: "verify-full",
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    query_timeout: 15,
    // The pooled address hands out a different server connection for each statement.
    prepare: false,
    fetch_types: false,
    onnotice: false,
  });
  return async (f) => {
    await sql`
      insert into public.feedback
        (site, understood, stuck, would_use, why, name, may_quote, app_commit)
      values
        (${f.site}, ${f.understood}, ${f.stuck}, ${f.wouldUse}, ${f.why}, ${f.name}, ${f.mayQuote}, ${commit})`;
  };
}

/** Adds the route; without `save` (no database set) it says so with a 503. */
export function feedbackRoute(
  app: FastifyInstance,
  save: SaveFeedback | null,
  onFailure: (reason: string) => void,
  now: () => number = Date.now,
): void {
  let day = "";
  let kept = 0;
  // Requests are logged with the client's address at `info`; this one is not, as the form promises.
  app.post("/api/feedback", { bodyLimit: 32_768, logLevel: "warn" }, async (req, reply) => {
    const feedback = readFeedback(req.body);
    if (typeof feedback === "string") return reply.code(400).send({ error: feedback });
    if (save === null) return reply.code(503).send({ error: "not_saved" });
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) [day, kept] = [today, 0];
    if (kept >= FEEDBACK_PER_DAY) return reply.code(503).send({ error: "not_saved" });
    kept++;
    try {
      await save(feedback);
    } catch (error) {
      kept--;
      // The code only: a database message can repeat the answer.
      const code = (error as { code?: unknown } | null)?.code;
      onFailure(typeof code === "string" ? code : "unknown");
      return reply.code(503).send({ error: "not_saved" });
    }
    return { saved: true };
  });
}
