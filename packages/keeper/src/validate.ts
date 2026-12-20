/**
 * Validation of the model's final answer (SPEC 3.7, step 6). Any failure
 * rejects the whole answer; nothing is clamped or repaired. The contracts
 * are the boundary; this check only keeps a bad answer from reaching them.
 */
import { MIN_BUY } from "./constants.ts";

export const REASON_CODES = [
  "price_near_reference",
  "premium_high",
  "nav_stale",
  "reserves_moved",
  "deadline_near",
  "steady_accumulation",
  "insufficient_data",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export interface ModelAnswer {
  action: "buy" | "wait";
  /** USDC base units; 0 for `wait`. */
  amount: bigint;
  recheckAfterHours: number;
  reasonCode: ReasonCode;
  note: string;
}

/** JSON schema of the final answer, sent as the structured output format. */
export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["buy", "wait"] },
    amount: {
      type: "integer",
      description: "USDC base units (7 decimals). 0 when action is wait.",
    },
    recheck_after_hours: { type: "integer" },
    reason_code: { type: "string", enum: [...REASON_CODES] },
    note: { type: "string" },
  },
  required: ["action", "amount", "recheck_after_hours", "reason_code", "note"],
  additionalProperties: false,
} as const;

export const NOTE_MAX = 160;
/** Shown instead of a note that fails sanitising. */
export const NOTE_TEMPLATE = "Decision recorded; see the reason code.";

/**
 * Plain text only: no angle brackets, links or bare domains, no invisible
 * or bidirectional control characters, nothing shaped like a Stellar
 * address or hex key. Such a note is replaced, not edited.
 */
export function sanitiseNote(note: string): string {
  const unsafe =
    /[<>]/.test(note) ||
    /https?:|www\.|:\/\//i.test(note) ||
    /\b[GCM][A-Z2-7]{55}\b/.test(note) ||
    /[0-9a-f]{32,}/i.test(note) ||
    // A bare domain such as "evil.example/x" reads as a link even without a scheme.
    /\b[a-z0-9-]+\.[a-z]{2,}(\/|\b)/i.test(note) ||
    // Zero-width and bidirectional controls can make the shown text differ from the stored text.
    /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(note) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(note);
  return unsafe ? NOTE_TEMPLATE : note.trim();
}

export type Validation = { ok: true; answer: ModelAnswer } | { ok: false; error: string };

export function validateAnswer(raw: unknown, cap: bigint): Validation {
  const fail = (error: string): Validation => ({ ok: false, error });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("not an object");
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (keys !== "action,amount,note,reason_code,recheck_after_hours") return fail(`fields ${keys}`);

  const { action, amount, recheck_after_hours: recheck, reason_code: reason, note } = o;
  if (action !== "buy" && action !== "wait") return fail("action");
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) return fail("amount type");
  const units = BigInt(amount);
  if (action === "buy" && (units < MIN_BUY || units > cap)) return fail("amount range");
  if (action === "wait" && units !== 0n) return fail("amount for wait");
  if (typeof recheck !== "number" || !Number.isInteger(recheck) || recheck < 1 || recheck > 24) {
    return fail("recheck_after_hours");
  }
  if (typeof reason !== "string" || !(REASON_CODES as readonly string[]).includes(reason)) {
    return fail("reason_code");
  }
  if (typeof note !== "string" || note.length > NOTE_MAX) return fail("note");
  return {
    ok: true,
    answer: {
      action,
      amount: units,
      recheckAfterHours: recheck,
      reasonCode: reason as ReasonCode,
      note: sanitiseNote(note),
    },
  };
}
