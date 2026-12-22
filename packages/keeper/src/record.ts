/**
 * Decision records (SPEC 3.7 and decision 21): canonical JSON signed with
 * the network's ML-DSA-65 agent key. A record proves that the keeper key
 * signed these inputs and this decision; `decider` and `model_response` are
 * the operator's statement.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "@bondfire/core";

import type { BuyKind } from "./due.ts";
import type { RuleCause } from "./route.ts";
import type { ReasonCode } from "./validate.ts";

export const RECORD_VERSION = 2;
const DOMAIN = new TextEncoder().encode("bondfire/v1/decision\n");

export interface DecisionInputs {
  fuel: bigint;
  remaining: bigint;
  /** The plan: at most `amount` a buy, `buys` buys in any `period` ledgers. */
  amount: bigint;
  buys: number;
  period: number;
  max_price: bigint;
  cap: bigint;
  /** Hours, or `null` when older than the chain reports. */
  waiting_hours: number | null;
  quote_out: bigint;
  quote_price: bigint;
  guard_floor: bigint;
  nav: bigint | null;
  nav_age_seconds: number | null;
  reserves: bigint[];
}

export interface ModelResponseInfo {
  id: string;
  model: string;
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
}

export interface DecisionRecord {
  v: number;
  network: string;
  camp: string;
  ledger: number;
  inputs: DecisionInputs;
  /** The period's regular buy, or the one more on a dip. */
  kind: BuyKind;
  /** USTRY an immediate buy of `cap` would have received. */
  immediate_quote: bigint;
  action: "buy" | "wait" | "skip";
  amount: bigint;
  reason_code: ReasonCode | null;
  note: string | null;
  /** From a model answer: when to ask again. */
  recheck_after_hours: number | null;
  decider: "model" | "rule";
  cause: RuleCause | null;
  model_response: ModelResponseInfo | null;
  tx_hash: string | null;
}

export interface SignedRecord {
  record: DecisionRecord;
  /** sha256 of the agent public key, hex (the vault's `agent_key_hash`). */
  agent_key_hash: string;
  /** ML-DSA-65 signature over DOMAIN || canonical(record), hex. */
  signature: string;
}

/** JSON with sorted keys, no whitespace and bigints as decimal strings. */
export function canonical(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number in a record");
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  throw new Error(`cannot encode ${typeof value}`);
}

function message(record: DecisionRecord): Uint8Array {
  const body = new TextEncoder().encode(canonical(record));
  const out = new Uint8Array(DOMAIN.length + body.length);
  out.set(DOMAIN, 0);
  out.set(body, DOMAIN.length);
  return out;
}

export function signRecord(
  record: DecisionRecord,
  agent: { publicKey: Uint8Array; secretKey: Uint8Array },
): SignedRecord {
  return {
    record,
    agent_key_hash: toHex(sha256(agent.publicKey)),
    signature: toHex(ml_dsa65.sign(message(record), agent.secretKey)),
  };
}

export function verifyRecord(signed: SignedRecord, agentPublicKey: Uint8Array): boolean {
  if (toHex(sha256(agentPublicKey)) !== signed.agent_key_hash) return false;
  // Buffer, not fromHex: a malformed signature in a log file is invalid, not an exception.
  return ml_dsa65.verify(
    Buffer.from(signed.signature, "hex"),
    message(signed.record),
    agentPublicKey,
  );
}

/** The hash a published record is known by (check (c) of decision 21). */
export function recordHash(signed: SignedRecord): string {
  return toHex(sha256(new TextEncoder().encode(canonical(signed))));
}

/** One JSONL line; bigints become decimal strings. */
export function toJsonLine(signed: SignedRecord): string {
  return canonical(signed);
}
