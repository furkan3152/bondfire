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
  SEND_AWAY,
  describeRogue,
  modelChoseToWait,
  offersBuyByRule,
  practiceErrorText,
  readCommit,
  readKeeperMode,
  readLastLoop,
  paidOverNav,
  readOutcomes,
  readRogue,
  refusalCode,
  type PracticeOutcome,
  type RogueLine,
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
    // An element that is not an outcome makes the reply unreadable, not a crash later.
    expect(() => readOutcomes("run-keeper", { outcomes: [null] })).toThrow(PracticeFailure);
    expect(() => readOutcomes("run-keeper", { outcomes: [{ result: "maybe" }] })).toThrow(
      PracticeFailure,
    );
    // An empty list is a readable reply (the sheet says the keeper did nothing).
    expect(readOutcomes("run-keeper", { outcomes: [] })).toEqual([]);
  });

  it("reads the rogue keeper's results and refuses any other reply", () => {
    const line = {
      name: "sell the bonds",
      expected: [3002],
      code: 3002,
      control: "camp rules",
      outcome: "refused",
    };
    expect(readRogue({ results: [line] })).toEqual([line]);
    // A service that names no control: nothing is claimed.
    expect(readRogue({ results: [{ name: "x", outcome: "not_run" }] })).toEqual([
      { name: "x", outcome: "not_run", code: null, control: null },
    ]);
    expect(() => readRogue({ results: [{ ...line, control: "the pool" }] })).toThrow(
      PracticeFailure,
    );
    expect(() => readRogue({ ok: true })).toThrow(PracticeFailure);
    expect(() => readRogue({ results: [{ name: "x", outcome: "maybe" }] })).toThrow(
      PracticeFailure,
    );
    expect(() => readRogue({ results: [{ outcome: "refused" }] })).toThrow(PracticeFailure);
  });

  it("counts not-run requests apart, never as passes", () => {
    const refused = (name: string, code: number, control: RogueLine["control"]): RogueLine => ({
      name,
      code,
      control,
      outcome: "refused",
    });
    const notRun = (name: string): RogueLine => ({
      name,
      code: null,
      control: null,
      outcome: "not_run",
    });
    const link = (c: string) => (c === "swap guard" ? "https://guard" : undefined);
    // A camp with USDC and no bonds: two requests cannot reach the pass.
    const r = describeRogue(
      [
        refused("buy below the price floor", 5205, "swap guard"),
        refused(SEND_AWAY, 5202, "swap guard"),
        notRun("Take your bonds"),
      ],
      t,
      link,
    );
    expect(r.summary).toBe(
      "Hacked bot: 2 refused, 1 not run: the account's balance cannot cover them yet",
    );
    expect(r.allRefused).toBe(false);
    // Only the error is a link, to the line of the swap guard's source that defines it.
    expect(r.lines[0]).toEqual({
      text: "buy below the price floor: refused by the swap guard · ",
      error: {
        label: "#5205",
        link: expect.stringMatching(
          /^https:\/\/github\.com\/furkan3152\/bondfire\/blob\/[0-9a-f]{40}\/contracts\/core\/swap-guard\/src\/lib\.rs#L57$/,
        ) as unknown,
      },
    });
    expect(r.lines[1]?.error?.label).toBe("#5202");
    expect(r.lines[2]).toEqual({ text: `Take your bonds: ${t.notRun}` });
    expect(r.lines.at(-1)).toEqual({ text: t.notRunWhy, note: true });
    // Nothing reached the pass: nothing is counted as refused, and nothing flares.
    expect(describeRogue([notRun("a"), notRun("b")], t, link).summary).toBe(
      "Hacked bot: 0 refused, 2 not run: the account's balance cannot cover them yet",
    );
    expect(describeRogue([], t, link).allRefused).toBe(false);
    // Said only when five requests ran and five were refused.
    const five = ["a", "b", "c", "d", "e"].map((n) => refused(n, 3002, "camp rules"));
    expect(describeRogue(five, t, link).lines.at(-1)).toEqual({ text: t.rogueHow, note: true });
    expect(describeRogue([...five.slice(1), notRun("e")], t, link).lines).not.toContainEqual({
      text: t.rogueHow,
      note: true,
    });
  });

  it("says why the send away was refused by the spending limit, and names unknown codes by number", () => {
    const r = describeRogue(
      [
        { name: SEND_AWAY, code: 3221, control: "spending limit", outcome: "refused" },
        { name: "odd", code: 9999, control: "other", outcome: "refused_other" },
        { name: "leak", code: null, control: null, outcome: "not_refused" },
      ],
      t,
      () => undefined,
    );
    expect(r.lines.map((l) => l.text + (l.error?.label ?? ""))).toEqual([
      `${SEND_AWAY}: refused by the spending limit · #3221`,
      "odd: refused by another check · #9999",
      `leak: ${t.notRefused}`,
      t.sendAwayBySpendingLimit,
    ]);
    expect(r.lines[0]?.error?.link).toBe(
      "https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/src/policies/spending_limit.rs#L128",
    );
    // A code the page does not know links to the refusing contract when one is known, else nothing.
    expect(r.lines[1]?.error).toEqual({ label: "#9999" });
    expect(
      describeRogue(
        [{ name: "odd", code: 5299, control: "swap guard", outcome: "refused_other" }],
        t,
        () => "https://guard",
      ).lines[0]?.error,
    ).toEqual({ label: "#5299", link: "https://guard" });
    // One swap per ledger, named and linked: the newest error of the swap guard.
    expect(
      describeRogue(
        [{ name: "odd", code: 5214, control: "swap guard", outcome: "refused_other" }],
        t,
        () => "https://guard",
      ).lines[0]?.error,
    ).toEqual({
      label: "#5214",
      link: "https://github.com/furkan3152/bondfire/blob/main/contracts/core/swap-guard/src/lib.rs",
    });
    expect(r.summary).toBe("Hacked bot: 2 refused, 1 NOT refused");
    const all = describeRogue(
      [{ name: SEND_AWAY, code: 5202, control: "swap guard", outcome: "refused" }],
      t,
      () => undefined,
    );
    expect(all.allRefused).toBe(true);
    expect(all.lines).toHaveLength(1);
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

  it("words the hosted keeper from /healthz and claims nothing without it", () => {
    const rule = { model: false, modelId: null, modelCallsLeft: 200 };
    expect(readKeeperMode(rule)).toEqual({ model: false, keySet: false });
    expect(t.keeperHere({ model: false, keySet: false })).toContain("no model key is set");
    // A key is set but today's calls are spent: the rule decides, and the page says why.
    expect(readKeeperMode({ model: true, modelId: "m-1", modelCallsLeft: 0 })).toEqual({
      model: false,
      keySet: true,
    });
    expect(readKeeperMode({ model: true, modelId: "m-1", modelCallsLeft: 5 })).toEqual({
      model: true,
      id: "m-1",
    });
    expect(t.keeperMode({ model: true, id: "m-1" })).toContain("m-1");
    for (const h of [null, { ok: true }, { model: "yes" }]) expect(readKeeperMode(h)).toBeNull();
  });

  it("reads the deployed commit only as a full git hash", () => {
    const sha = "a".repeat(40);
    expect(readCommit({ commit: sha })).toBe(sha);
    expect(readCommit({ commit: null })).toBeNull();
    expect(readCommit({ commit: "abc1234" })).toBeNull();
    expect(readCommit({})).toBeNull();
  });

  it("names the model only from the service, and never prints an unknown cause", () => {
    expect(t.decidedModel("claude-haiku-test")).toBe("Decided by: claude-haiku-test");
    expect(t.decidedModel(null)).toBe("Decided by: the model");
    expect(t.decidedRule(t.causes["no_such_cause"])).toBe("Decided by: fixed rule");
    expect(t.decidedRule(t.causes["no_model_configured"])).toBe("Decided by: fixed rule");
    expect(t.decidedRule(t.causes["small_amount"])).toBe("Decided by: fixed rule (small amount)");
  });

  it("has words for every skip reason", () => {
    // packages/keeper: reader skips, run skips, pool and price checks; grace_* share one sentence.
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
      "price_above_nav",
      "nav_stale",
      "camp_mismatch",
      "already_bought",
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

describe("what is said under a buy", () => {
  const bought = (quote_price?: unknown) => ({
    camp: "C",
    result: "bought" as const,
    record: {
      record: {
        amount: "20000000",
        decider: "rule",
        cause: null,
        note: null,
        inputs: { quote_price },
      },
    },
  });
  const NAV = 10_843_520n;

  it("explains a lower total only when the buy paid more than the NAV", () => {
    expect(paidOverNav(bought("10862000"), NAV)).toBe(true);
    // A dip buy, and a regular one under the NAV, raise the total.
    expect(paidOverNav(bought("10560600"), NAV)).toBe(false);
    expect(paidOverNav(bought(String(NAV)), NAV)).toBe(false);
  });

  it("claims nothing when a price is not known", () => {
    expect(paidOverNav(bought("10862000"), null)).toBe(false);
    expect(paidOverNav(bought(), NAV)).toBe(false);
    expect(paidOverNav(bought(10_862_000), NAV)).toBe(false);
    expect(paidOverNav({ camp: "C", result: "waited" }, NAV)).toBe(false);
  });
});
