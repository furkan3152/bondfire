/**
 * The decision log on disk: one JSONL file per camp under
 * `<dir>/<network>/<camp>.jsonl` (decision 21). The directory is a checkout
 * of the network's log branch; `publish` commits the run's records in one
 * commit and pushes. A failed push is retried on the next run and never
 * blocks or repeats a buy.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { recordHash, toJsonLine, verifyRecord, type SignedRecord } from "./record.ts";

const BIGINT_INPUTS = [
  "fuel",
  "remaining",
  "weekly_limit",
  "max_price",
  "cap",
  "quote_out",
  "quote_price",
  "guard_floor",
] as const;

/** Parses one JSONL line, turning the decimal strings back into bigints. */
export function parseRecordLine(line: string): SignedRecord {
  const signed = JSON.parse(line) as SignedRecord;
  const r = signed.record as unknown as Record<string, unknown> & {
    inputs: Record<string, unknown>;
  };
  const big = (v: unknown): bigint => {
    if (typeof v !== "string" || !/^-?\d+$/.test(v)) throw new Error("not an integer string");
    return BigInt(v);
  };
  for (const k of BIGINT_INPUTS) r.inputs[k] = big(r.inputs[k]);
  r.inputs.nav = r.inputs.nav === null ? null : big(r.inputs.nav);
  r.inputs.reserves = (r.inputs.reserves as unknown[]).map(big);
  r.immediate_quote = big(r.immediate_quote);
  r.amount = big(r.amount);
  return signed;
}

export class DecisionLog {
  constructor(
    readonly dir: string,
    readonly network: string,
  ) {}

  private file(camp: string): string {
    if (!/^C[A-Z2-7]{55}$/.test(camp)) throw new Error("not a contract address");
    return join(this.dir, this.network, `${camp}.jsonl`);
  }

  /** Published records of a camp, oldest first. Throws when unreadable. */
  read(camp: string): SignedRecord[] {
    const file = this.file(camp);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map(parseRecordLine);
  }

  /**
   * Checks (b)-(d) of decision 21 for one new record; (a), the on-chain
   * key hash, is checked by the caller before it signs.
   */
  accepts(signed: SignedRecord, agentPublicKey: Uint8Array, currentLedger: number): string | null {
    if (!verifyRecord(signed, agentPublicKey)) return "signature";
    const existing = this.read(signed.record.camp);
    const hash = recordHash(signed);
    if (existing.some((r) => recordHash(r) === hash)) return "duplicate";
    const lastLedger = existing.at(-1)?.record.ledger ?? 0;
    if (signed.record.ledger <= lastLedger) return "ledger_not_after_last";
    if (signed.record.ledger > currentLedger) return "ledger_ahead";
    return null;
  }

  append(signed: SignedRecord): void {
    const file = this.file(signed.record.camp);
    mkdirSync(join(this.dir, this.network), { recursive: true });
    appendFileSync(file, toJsonLine(signed) + "\n");
  }

  /** Commits and pushes when the directory is a git checkout; returns the commit or null. */
  publish(message: string): string | null {
    if (!existsSync(join(this.dir, ".git"))) return null;
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", this.dir, ...args], { encoding: "utf8" }).trim();
    git("add", "--", this.network);
    if (git("status", "--porcelain", "--", this.network) === "") return null;
    git("-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
    const commit = git("rev-parse", "HEAD");
    try {
      git("push", "-q", "origin", "HEAD");
    } catch {
      // The next run pushes again; the records are already committed.
    }
    return commit;
  }
}
