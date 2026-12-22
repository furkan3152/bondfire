import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { LEDGER_SECONDS, PERIOD_DAY, PERIOD_MONTH, PERIOD_WEEK } from "@bondfire/core/entry";
import { describe, expect, it } from "vitest";

import {
  allowanceSince,
  fuelSince,
  remainingAt,
  waitingSeconds,
  type Spending,
} from "../src/clock.ts";
import {
  DEADLINE,
  GRACE,
  MAX_MODEL_CALLS,
  MIN_BUY,
  MODEL_MIN_CAP,
  UNIT,
  deadlineOf,
  graceOf,
} from "../src/constants.ts";
import { agentFromSecret, campConfigOf, loadConfig } from "../src/config.ts";
import { DecisionLog, parseRecordLine } from "../src/log.ts";
import {
  RECORD_VERSION,
  canonical,
  recordHash,
  signRecord,
  toJsonLine,
  verifyRecord,
  type DecisionRecord,
} from "../src/record.ts";
import { route, ruleDecision, type RouteInput } from "../src/route.ts";
import { NOTE_TEMPLATE, sanitiseNote, validateAnswer } from "../src/validate.ts";

const CAMP = "CBRENANUDVGDQ7P2ICNEUCFCNUX73LS4VPK5H24BI2P7EPIQQTWHFFLZ";

describe("clock: allowance replay", () => {
  const s: Spending = {
    limit: 20n * UNIT,
    periodLedgers: 100,
    history: [
      { amount: 15n * UNIT, ledger: 10 },
      { amount: 5n * UNIT, ledger: 50 },
    ],
  };

  it("follows the policy's rolling window", () => {
    expect(remainingAt(s, 9)).toBe(20n * UNIT);
    expect(remainingAt(s, 10)).toBe(5n * UNIT);
    expect(remainingAt(s, 50)).toBe(0n);
    // The first entry leaves the window at 10 + 100.
    expect(remainingAt(s, 110)).toBe(15n * UNIT);
    expect(remainingAt(s, 150)).toBe(20n * UNIT);
  });

  it("T_allow is the ledger the allowance last rose to MIN_BUY", () => {
    expect(allowanceSince(s, 120)).toBe(110);
    expect(allowanceSince(s, 80)).toBeNull(); // 0 left: not allowed at all
    expect(allowanceSince({ ...s, history: [] }, 80)).toBeNull(); // never spent: start of time
    // Never below MIN_BUY: the start of time.
    expect(allowanceSince({ ...s, history: [{ amount: UNIT, ledger: 10 }] }, 50)).toBeNull();
  });
});

describe("clock: fuel and waiting", () => {
  it("fuel present before the transfers dates from the last buy", () => {
    expect(fuelSince(5n * UNIT, 1000, [{ amount: 2n * UNIT, ledger: 1100 }])).toBe(1000);
  });

  it("otherwise from the transfer that crossed MIN_BUY", () => {
    const half = UNIT / 2n;
    expect(
      fuelSince(UNIT + half, 1000, [
        { amount: half, ledger: 1100 },
        { amount: UNIT, ledger: 1200 },
      ]),
    ).toBe(1200);
  });

  it("a camp that never bought and has older fuel counts as old", () => {
    expect(fuelSince(5n * UNIT, 0, [])).toBeNull();
    expect(fuelSince(5n * UNIT, 0, [{ amount: 5n * UNIT, ledger: 77 }])).toBe(77);
  });

  it("waiting uses the later term; unknown times count as older than any deadline", () => {
    const times: Record<number, number> = { 100: 1_000, 200: 5_000 };
    const at = (l: number) => times[l] ?? null;
    expect(waitingSeconds(9_000, 100, 200, at)).toBe(4_000);
    expect(waitingSeconds(9_000, 100, null, at)).toBe(8_000);
    expect(waitingSeconds(9_000, 300, null, at)).toBe(Number.POSITIVE_INFINITY);
    expect(waitingSeconds(9_000, null, null, at)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("route and the fixed rule", () => {
  const base: RouteInput = {
    modelConfigured: true,
    cap: 10n * UNIT,
    waiting: 3600,
    deadline: DEADLINE,
    modelCallsInWindow: 0,
    tokenBudgetLeft: true,
    recheckAt: null,
    now: 100,
  };

  it("goes to the model only when every condition holds", () => {
    expect(route(base)).toEqual({ path: "model" });
    expect(route({ ...base, modelConfigured: false })).toEqual({
      path: "rule",
      cause: "no_model_configured",
    });
    expect(route({ ...base, cap: MODEL_MIN_CAP - 1n })).toEqual({
      path: "rule",
      cause: "small_amount",
    });
    expect(route({ ...base, waiting: DEADLINE })).toEqual({ path: "rule", cause: "deadline" });
    expect(route({ ...base, modelCallsInWindow: null })).toEqual({
      path: "rule",
      cause: "log_unreachable",
    });
    expect(route({ ...base, modelCallsInWindow: MAX_MODEL_CALLS })).toEqual({
      path: "rule",
      cause: "budget",
    });
    expect(route({ ...base, tokenBudgetLeft: false })).toEqual({ path: "rule", cause: "budget" });
    expect(route({ ...base, recheckAt: 101 })).toEqual({ path: "skip", reason: "recheck_pending" });
    expect(route({ ...base, recheckAt: 100 })).toEqual({ path: "model" });
  });

  it("the deadline overrides a pending re-check", () => {
    expect(route({ ...base, waiting: DEADLINE, recheckAt: 10_000 })).toEqual({
      path: "rule",
      cause: "deadline",
    });
  });

  it("never makes a daily plan wait for the model as long as a weekly one", () => {
    expect([graceOf(PERIOD_WEEK), deadlineOf(PERIOD_WEEK)]).toEqual([GRACE, DEADLINE]);
    expect([graceOf(PERIOD_MONTH), deadlineOf(PERIOD_MONTH)]).toEqual([GRACE, DEADLINE]);
    const day = PERIOD_DAY * LEDGER_SECONDS;
    expect(graceOf(PERIOD_DAY)).toBeLessThan(day / 6);
    expect(deadlineOf(PERIOD_DAY)).toBeLessThan(day / 2);
  });

  it("buys the cap at once without a model, for small amounts and at the deadline", () => {
    for (const cause of ["no_model_configured", "small_amount", "deadline"] as const) {
      expect(ruleDecision(cause, 7n * UNIT, 0, GRACE)).toEqual({
        action: "buy",
        amount: 7n * UNIT,
      });
    }
  });

  it("after a model failure it waits out GRACE, then buys", () => {
    for (const cause of ["model_timeout", "model_invalid", "log_unreachable", "budget"] as const) {
      expect(ruleDecision(cause, 7n * UNIT, GRACE - 1, GRACE)).toEqual({
        action: "skip",
        reason: "grace",
      });
      expect(ruleDecision(cause, 7n * UNIT, GRACE, GRACE)).toEqual({
        action: "buy",
        amount: 7n * UNIT,
      });
      // A dip buy has no grace.
      expect(ruleDecision(cause, 7n * UNIT, 0, 0)).toEqual({ action: "buy", amount: 7n * UNIT });
    }
  });
});

describe("model answer validation (nothing is clamped or repaired)", () => {
  const cap = 20n * UNIT;
  const ok = {
    action: "buy",
    amount: 5 * 1e7,
    recheck_after_hours: 6,
    reason_code: "price_near_reference",
    note: "Price is close to NAV.",
  };

  it("accepts a well-formed answer", () => {
    const v = validateAnswer(ok, cap);
    expect(v.ok && v.answer).toEqual({
      action: "buy",
      amount: 5n * UNIT,
      recheckAfterHours: 6,
      reasonCode: "price_near_reference",
      note: "Price is close to NAV.",
    });
    expect(validateAnswer({ ...ok, action: "wait", amount: 0 }, cap).ok).toBe(true);
  });

  it("rejects every out-of-bounds or malformed field", () => {
    const bad: unknown[] = [
      null,
      [],
      "buy",
      { ...ok, extra: 1 },
      { action: "buy", amount: 1e7, recheck_after_hours: 1, reason_code: "price_near_reference" },
      { ...ok, action: "sell" },
      { ...ok, amount: Number(MIN_BUY) - 1 },
      { ...ok, amount: Number(cap) + 1 },
      { ...ok, amount: 2.5e7 + 0.5 },
      { ...ok, amount: "50000000" },
      { ...ok, action: "wait", amount: 1e7 },
      { ...ok, recheck_after_hours: 0 },
      { ...ok, recheck_after_hours: 25 },
      { ...ok, recheck_after_hours: 1.5 },
      { ...ok, reason_code: "moon" },
      { ...ok, note: "x".repeat(161) },
      { ...ok, note: 5 },
    ];
    for (const b of bad) expect(validateAnswer(b, cap).ok).toBe(false);
  });

  it("replaces unsafe notes with the template", () => {
    for (const n of [
      "See https://example.com",
      "<b>buy</b>",
      "send to GCUHA52LUDCKTJA5JQ2QEBVPF3WDN4XLVA3KRQF3D44CVBRSKXOPP24D",
      `key ${"ab".repeat(20)}`,
      "line\nbreak",
    ]) {
      expect(sanitiseNote(n)).toBe(NOTE_TEMPLATE);
    }
    expect(sanitiseNote(" Premium is 0.2% over NAV. ")).toBe("Premium is 0.2% over NAV.");
  });
});

function sampleRecord(ledger: number): DecisionRecord {
  return {
    v: RECORD_VERSION,
    network: "testnet",
    camp: CAMP,
    ledger,
    kind: "regular",
    inputs: {
      fuel: 23n * UNIT,
      remaining: 20n * UNIT,
      amount: 20n * UNIT,
      buys: 1,
      period: PERIOD_WEEK,
      max_price: 11_509_976n,
      cap: 20n * UNIT,
      waiting_hours: 0,
      quote_out: 181_000_000n,
      quote_price: 11_049_723n,
      guard_floor: 173_762_400n,
      nav: null,
      nav_age_seconds: null,
      reserves: [19_000_000_000n, 17_000_000_000n],
    },
    immediate_quote: 181_000_000n,
    action: "buy",
    amount: 20n * UNIT,
    reason_code: null,
    note: null,
    recheck_after_hours: null,
    decider: "rule",
    cause: "no_model_configured",
    model_response: null,
    tx_hash: "5cefc18a4e5977997fb8d30446f689b38cd6b886520339b8992b8e46cd4d706a",
  };
}

describe("decision records", () => {
  const agent = ml_dsa65.keygen(new Uint8Array(32).fill(9));
  const other = ml_dsa65.keygen(new Uint8Array(32).fill(8));

  it("canonical JSON sorts keys, drops undefined and writes bigints as strings", () => {
    expect(canonical({ b: 1n, a: [true, null], c: undefined })).toBe('{"a":[true,null],"b":"1"}');
    expect(() => canonical({ x: Number.NaN })).toThrow();
  });

  it("signs, verifies, and survives a JSONL round trip", () => {
    const signed = signRecord(sampleRecord(10), agent);
    expect(verifyRecord(signed, agent.publicKey)).toBe(true);
    expect(verifyRecord(signed, other.publicKey)).toBe(false);
    const back = parseRecordLine(toJsonLine(signed));
    expect(back.record.amount).toBe(20n * UNIT);
    expect(back.record.inputs.reserves).toEqual([19_000_000_000n, 17_000_000_000n]);
    expect(verifyRecord(back, agent.publicKey)).toBe(true);
    expect(recordHash(back)).toBe(recordHash(signed));
  });

  it("a changed field breaks the signature", () => {
    const signed = signRecord(sampleRecord(10), agent);
    const tampered = { ...signed, record: { ...signed.record, amount: 21n * UNIT } };
    expect(verifyRecord(tampered, agent.publicKey)).toBe(false);
  });

  it("the log applies checks (b)-(d) of decision 21", () => {
    const log = new DecisionLog(mkdtempSync(join(tmpdir(), "bondfire-log-")), "testnet");
    const first = signRecord(sampleRecord(10), agent);
    expect(log.accepts(first, agent.publicKey, 20)).toBeNull();
    log.append(first);
    expect(log.accepts(first, agent.publicKey, 20)).toBe("duplicate");
    expect(log.accepts(signRecord(sampleRecord(10), agent), agent.publicKey, 20)).toBe(
      "ledger_not_after_last",
    );
    expect(log.accepts(signRecord(sampleRecord(30), agent), agent.publicKey, 20)).toBe(
      "ledger_ahead",
    );
    expect(log.accepts(signRecord(sampleRecord(15), other), agent.publicKey, 20)).toBe("signature");
    expect(log.accepts(signRecord(sampleRecord(15), agent), agent.publicKey, 20)).toBeNull();
    expect(log.read(CAMP)).toHaveLength(1);
    expect(readFileSync(join(log.dir, "testnet", `${CAMP}.jsonl`), "utf8").endsWith("\n")).toBe(
      true,
    );
    expect(() => log.read("../etc/passwd")).toThrow(/not a contract/);
  });
});

describe("deployment record and agent key", () => {
  const repoRoot = new URL("../../../", import.meta.url);
  /** A copy of config/testnet.json with `change` applied, in a temporary root. */
  function rootWith(change: (file: { agent: { keyHash: string } }) => void): URL {
    const file = JSON.parse(readFileSync(new URL("config/testnet.json", repoRoot), "utf8")) as {
      agent: { keyHash: string };
    };
    change(file);
    const root = mkdtempSync(join(tmpdir(), "bondfire-config-"));
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", "testnet.json"), JSON.stringify(file));
    return pathToFileURL(`${root}/`);
  }

  it("reads the committed testnet record; a camp call names its real verifiers", () => {
    const cfg = loadConfig("testnet", repoRoot, {});
    const camp = campConfigOf(cfg);
    expect(camp.lmsVerifier).toMatch(/^C[A-Z2-7]{55}$/);
    expect(camp.lmsVerifier).not.toBe(camp.mldsaVerifier);
    expect(camp.pool).toBe(cfg.pool);
  });

  it("refuses a record whose published agent key does not match its hash", () => {
    const root = rootWith((f) => {
      f.agent.keyHash = "00".repeat(32);
    });
    expect(() => loadConfig("testnet", root, {})).toThrow("does not match its hash");
  });

  it("refuses an agent secret that is not the published key, or not a 32-byte seed", () => {
    const seed = new Uint8Array(32).fill(9);
    const published = {
      ...loadConfig("testnet", repoRoot, {}),
      agentPublicKey: ml_dsa65.keygen(seed).publicKey,
    };
    expect(agentFromSecret(Buffer.from(seed).toString("hex"), published).publicKey).toEqual(
      published.agentPublicKey,
    );
    expect(() => agentFromSecret("11".repeat(32), published)).toThrow(
      "not the published agent key",
    );
    expect(() => agentFromSecret("abc", published)).toThrow("32-byte hex seed");
  });
});
