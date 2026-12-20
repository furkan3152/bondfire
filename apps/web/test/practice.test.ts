/**
 * The keeper's pass sheet reads the practice service strictly: `Buy by rule
 * now` shows only when /healthz offers it and the model chose to wait, a
 * reply without outcomes is an error, and every skip reason the keeper can
 * report has words in English and Turkish.
 */
import { describe, expect, it } from "vitest";

import {
  modelChoseToWait,
  offersBuyByRule,
  readOutcomes,
  type PracticeOutcome,
} from "../src/ui/practice.ts";
import { strings } from "../src/ui/strings.ts";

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
    expect(() => readOutcomes("buy-by-rule", { bought: true })).toThrow(/unexpected reply/);
    expect(() => readOutcomes("buy-by-rule", { outcomes: {} })).toThrow(/unexpected reply/);
    expect(() => readOutcomes("run-keeper", null)).toThrow(/unexpected reply/);
  });

  it("has words for every skip reason in both languages", () => {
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
    const en = strings("en").skipReasons;
    const tr = strings("tr").skipReasons;
    for (const r of reasons) {
      expect(en[r], r).toBeTruthy();
      expect(tr[r], r).toBeTruthy();
      expect(tr[r], r).not.toBe(en[r]);
    }
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
  });
});
