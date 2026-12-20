/**
 * The keeper's pass sheet reads the practice service strictly: `Buy by rule
 * now` shows only when /healthz offers it and the model chose to wait, a
 * reply without outcomes is an error, every skip reason the keeper can
 * report has words, and a failed request shows a sentence, never its raw
 * code, claiming nothing was run only for a refusal made before a run.
 */
import { describe, expect, it } from "vitest";

import {
  PracticeFailure,
  PracticeRefusal,
  modelChoseToWait,
  offersBuyByRule,
  practiceErrorText,
  readLastLoop,
  readOutcomes,
  readRogue,
  refusalCode,
  type PracticeOutcome,
} from "../src/ui/practice.ts";
import { STRINGS as t } from "../src/ui/strings.ts";

const camp = "C".padEnd(56, "A");
const waited = (decider: string): PracticeOutcome => ({
  camp,
  result: "waited",
  record: { record: { amount: "0", decider, cause: null, note: null } },
});

describe("Buy by rule now", () => {
  it("is offered only when /healthz says buyByRule: true", () => {
    expect(offersBuyByRule({ ok: true, buyByRule: true })).toBe(true);
    expect(offersBuyByRule({ ok: true })).toBe(false);
    expect(offersBuyByRule({ buyByRule: "true" })).toBe(false);
    expect(offersBuyByRule(null)).toBe(false);
  });

  it("follows only a normal run in which the model chose to wait", () => {
    expect(modelChoseToWait("run-keeper", [waited("model")])).toBe(true);
    expect(modelChoseToWait("run-keeper", [waited("rule")])).toBe(false);
    expect(modelChoseToWait("run-keeper", [{ camp, result: "skipped", reason: "no_keeper" }])).toBe(
      false,
    );
    expect(modelChoseToWait("buy-by-rule", [waited("model")])).toBe(false);
    expect(modelChoseToWait("run-keeper", [])).toBe(false);
  });
});

describe("keeper replies", () => {
  it("reads the outcomes and refuses any other reply", () => {
    const outcomes = [waited("model")];
    expect(readOutcomes("run-keeper", { outcomes, swept: 0 })).toEqual(outcomes);
    expect(() => readOutcomes("buy-by-rule", { bought: true })).toThrow(PracticeFailure);
    expect(() => readOutcomes("buy-by-rule", { outcomes: {} })).toThrow(PracticeFailure);
    expect(() => readOutcomes("run-keeper", null)).toThrow(PracticeFailure);
  });

  it("reads the rogue keeper's results and refuses any other reply", () => {
    const line = {
      name: "sell the bonds",
      expected: [3002],
      code: 3002,
      control: "camp rules",
      outcome: "refused",
    };
    const note = "The spending limit runs before the swap guard.";
    expect(readRogue({ results: [line], note })).toEqual({ results: [line], note });
    // A service that names no control and sends no note: nothing is claimed.
    expect(readRogue({ results: [{ name: "x", outcome: "not_run" }] })).toEqual({
      results: [{ name: "x", outcome: "not_run", code: null, control: null }],
      note: null,
    });
    expect(() => readRogue({ results: [{ ...line, control: "the pool" }] })).toThrow(
      PracticeFailure,
    );
    expect(() => readRogue({ ok: true })).toThrow(PracticeFailure);
    expect(() => readRogue({ results: [{ name: "x", outcome: "maybe" }] })).toThrow(
      PracticeFailure,
    );
    expect(() => readRogue({ results: [{ outcome: "refused" }] })).toThrow(PracticeFailure);
  });

  it("names each control that can refuse a rogue request in words", () => {
    for (const c of ["spending limit", "swap guard", "camp rules", "other"] as const)
      expect(t.refusedBy[c]).toMatch(/^by /);
  });

  it("reads the hosted keeper loop's last run from /healthz", () => {
    const finished = {
      startedAt: 1797779017414,
      finishedAt: 1797779212653,
      rebalances: 2,
      rebalanceFailures: 0,
      bought: 2,
      waited: 0,
      skipped: { no_keeper: 17, grace_budget: 1, grace_model_timeout: 2 },
      failed: false,
    };
    expect(readLastLoop({ lastLoop: { finished, running: null } })).toEqual({
      finished: {
        finishedAt: 1797779212653,
        bought: 2,
        waited: 0,
        skipped: [
          ["no_keeper", 17],
          ["grace", 3],
        ],
        failed: false,
      },
      running: false,
    });
    expect(readLastLoop({ lastLoop: { finished: null, running: { bought: 0 } } })).toEqual({
      finished: null,
      running: true,
    });
    // No lastLoop, or one this page cannot read: nothing is claimed.
    expect(readLastLoop({ ok: true })).toBeNull();
    expect(
      readLastLoop({ lastLoop: { finished: { ...finished, bought: -1 }, running: null } }),
    ).toBeNull();
    expect(
      readLastLoop({ lastLoop: { finished: { ...finished, skipped: { x: "1" } }, running: null } }),
    ).toBeNull();
    expect(t.loopUtc(1797779212653)).toBe("2026-12-20 15:06 UTC");
  });

  it("names the model only from the service, and never prints an unknown cause", () => {
    expect(t.decidedModel("claude-haiku-test")).toBe("Decided by: claude-haiku-test");
    expect(t.decidedModel(null)).toBe("Decided by: the model");
    expect(t.decidedRule(t.causes["no_such_cause"])).toBe("Decided by: fixed rule");
    expect(t.decidedRule(t.causes["small_amount"])).toBe("Decided by: fixed rule (small amount)");
  });

  it("has words for every skip reason", () => {
    // packages/keeper: reader skips, run skips and pool checks; grace_* share one sentence.
    const reasons = [
      "no_keeper",
      "other_agent",
      "expired",
      "not_yet_valid",
      "below_min_buy",
      "rpc_error",
      "run_budget",
      "price_above_cap",
      "recheck_pending",
      "grace",
      "buy_outcome_unknown",
      "buy_failed",
      "pool_wasm_changed",
      "pool_swap_killed",
    ];
    for (const r of reasons) expect(t.skipReasons[r], r).toBeTruthy();
    expect(t.causes["practice_request"]).toBeTruthy();
  });
});

describe("practice refusals", () => {
  it("reads the service's error code and nothing else", () => {
    expect(refusalCode({ error: "busy" })).toBe("busy");
    expect(refusalCode({ error: 503 })).toBeNull();
    expect(refusalCode("busy")).toBeNull();
    expect(refusalCode(null)).toBeNull();
  });

  it("shows a sentence for each code, never the code itself", () => {
    const cases: [number, string][] = [
      [400, "practice_request"],
      [404, "not_a_camp"],
      [503, "busy"],
      [409, "no_model_wait"],
      [429, "rate_limited"],
      [400, "camp"],
    ];
    for (const [status, code] of cases) {
      const text = practiceErrorText(new PracticeRefusal("buy-by-rule", status, code), t);
      expect(text, code).toBe(t.practiceErrors[code]);
      // A sentence, not a code: capital first, full stop last, no snake_case.
      expect(text, code).toMatch(/^[A-Z][^_]*\.$/);
    }
  });

  it("claims nothing was run only for a refusal made before a run", () => {
    const text = (status: number, code: string | null) =>
      practiceErrorText(new PracticeRefusal("run-keeper", status, code), t);
    // A 500 can come after a buy was submitted; a host's 502/503/504 page says nothing either.
    for (const [status, code] of [
      [500, "internal"],
      [502, null],
      [503, null],
      [504, "bad_gateway"],
    ] as const) {
      expect(text(status, code), String(status)).toBe(t.practiceFailed);
      expect(text(status, code)).not.toMatch(/Nothing was/);
    }
    expect(text(400, "bad_request")).toBe(t.practiceRefused);
    expect(text(429, null)).toBe(t.practiceErrors["rate_limited"]);
    expect(practiceErrorText(new PracticeFailure("rogue", "unreachable"), t)).toBe(
      t.practiceUnreachable,
    );
    expect(practiceErrorText(new PracticeFailure("run-keeper", "unreadable"), t)).toBe(
      t.practiceUnreadable,
    );
    for (const s of [t.practiceFailed, t.practiceUnreachable, t.practiceUnreadable]) {
      expect(s).not.toMatch(/Stellar|Nothing was/);
    }
  });
});
