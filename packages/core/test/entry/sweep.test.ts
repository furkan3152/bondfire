import { describe, expect, it } from "vitest";

import {
  CAMP_CAP,
  TESTNET_CONVERT_MAX,
  UNIT,
  ROOM_MIN,
  SWEEP_FEE,
  capRoom,
  chainHoldActive,
  conservativeCampValue,
  conversionSend,
  conversionTarget,
  destMinFromQuote,
  exitHoldActive,
  holdEvidenceFromOperations,
  planConversion,
  planSweep,
  sweepWorthTrying,
  type HorizonOperationLike,
  type SweepInputs,
} from "../../src/entry/index.ts";

const ENTRY = "GENTRY";
const CAMP = "CCAMP";
const ok = (over: Partial<SweepInputs> = {}): SweepInputs => ({
  network: "mainnet",
  cap: 25n * UNIT,
  held: false,
  nextLeaf: 2,
  ownCamp: true,
  campValue: 0n,
  entryUsdc: 0n,
  spendableXlm: 100n * UNIT,
  ...over,
});
const FEES = { available: UNIT, fee: UNIT / 10n };
const sweep = (i: SweepInputs) => planSweep(i, FEES.available, FEES.fee);

/** A Horizon operation record with the fields the hold reads. */
const op = (token: number, fields: Partial<HorizonOperationLike>): HorizonOperationLike => ({
  type: "invoke_host_function",
  paging_token: String(token),
  transaction_successful: true,
  ...fields,
});
const campOut = (token: number) =>
  op(token, { asset_balance_changes: [{ type: "transfer", from: CAMP, to: ENTRY }] });
const sweepIn = (token: number) =>
  op(token, { asset_balance_changes: [{ type: "transfer", from: ENTRY, to: CAMP }] });
const sendOut = (token: number) => op(token, { type: "payment", from: ENTRY, to: "GEXCHANGE" });

describe("conversion", () => {
  it("conversion_refuses_quote_below_dest_min", () => {
    // destMin is the quote less 1%, in integers, rounded down.
    expect(destMinFromQuote(250_000_000n)).toBe(247_500_000n);
    expect(destMinFromQuote(1_000_001n)).toBe(990_000n);
    const plan = planConversion(40n * UNIT, 250_000_000n);
    expect(plan).toEqual({ sendXlm: 40n * UNIT, destMin: 247_500_000n });
    // No quote, a zero quote or a quote too small for a minimum: nothing is converted.
    expect(planConversion(40n * UNIT, 0n)).toBeNull();
    expect(planConversion(40n * UNIT, 1n)).toBeNull();
    expect(planConversion(0n, 250_000_000n)).toBeNull();
  });

  it("conversion_bounded_by_cap_room", () => {
    // Cap 25, camp worth 10, 5 USDC already waiting: convert for 10 USDC only.
    expect(conversionTarget(ok({ campValue: 10n * UNIT, entryUsdc: 5n * UNIT }))).toBe(10n * UNIT);
    expect(conversionTarget(ok({ campValue: 25n * UNIT }))).toBe("overCap");
    expect(conversionTarget(ok({ campValue: 20n * UNIT, entryUsdc: 5n * UNIT }))).toBe(
      "nothingToMove",
    );
    // XLM to send: what the quote needs for the room, never more than spendable.
    expect(conversionSend(100n * UNIT, 30n * UNIT)).toBe(30n * UNIT);
    expect(conversionSend(20n * UNIT, 30n * UNIT)).toBe(20n * UNIT);
    expect(conversionSend(0n, 30n * UNIT)).toBe(0n);
    expect(conversionTarget(ok({ spendableXlm: 0n }))).toBe("nothingToMove");
    // XLM worth less than the fee of carrying it (a tiny payment from a stranger) stays.
    expect(conversionTarget(ok({ spendableXlm: SWEEP_FEE.mainnet - 1n }))).toBe("nothingToMove");
    expect(conversionTarget(ok({ spendableXlm: SWEEP_FEE.mainnet }))).toBe(25n * UNIT);
  });

  it("testnet_conversion_bounded", () => {
    const testnet = ok({ network: "testnet", cap: CAMP_CAP.testnet });
    expect(conversionTarget(testnet)).toBe(TESTNET_CONVERT_MAX);
    expect(conversionTarget(ok({ network: "testnet", cap: 10n * UNIT }))).toBe(10n * UNIT);
    expect(conversionTarget(ok({ cap: 100n * UNIT }))).toBe(100n * UNIT);
  });

  it("onboarding_xlm_only_converts_then_sweeps", () => {
    // Only XLM arrived: the conversion is sized to the room ...
    const first = ok({ entryUsdc: 0n });
    expect(conversionTarget(first)).toBe(25n * UNIT);
    expect(sweep(first)).toBe("nothingToMove");
    // ... and the USDC it produced is swept, at most the room.
    expect(sweep({ ...first, entryUsdc: 24n * UNIT })).toEqual({
      asset: "usdc",
      amount: 24n * UNIT,
    });
  });
});

describe("sweep", () => {
  it("sweep_respects_cap", () => {
    expect(sweep(ok({ campValue: 20n * UNIT, entryUsdc: 30n * UNIT }))).toEqual({
      asset: "usdc",
      amount: 5n * UNIT,
    });
    expect(sweep(ok({ campValue: 25n * UNIT, entryUsdc: 30n * UNIT }))).toBe("overCap");
    expect(sweep(ok({ campValue: 30n * UNIT, entryUsdc: 30n * UNIT }))).toBe("overCap");
    expect(capRoom(25n * UNIT, 30n * UNIT)).toBe(0n);
    expect(capRoom(25n * UNIT, 10n * UNIT, 5n * UNIT)).toBe(10n * UNIT);
    expect(capRoom(25n * UNIT, 25n * UNIT - ROOM_MIN)).toBe(ROOM_MIN);
    expect(capRoom(25n * UNIT, 25n * UNIT - ROOM_MIN + 1n)).toBe(0n);
  });

  it("leaves an account alone that is full but for a rounding", () => {
    // A mainnet account of 24 Dec 2026: 0.0000015 USDC under the cap, 35 XLM waiting.
    const full = ok({ campValue: 25n * UNIT - 15n });
    expect(conversionTarget(full)).toBe("overCap");
    expect(sweep({ ...full, entryUsdc: UNIT })).toBe("overCap");
  });

  it("sweep_only_usdc_to_own_camp", () => {
    expect(sweep(ok({ ownCamp: false, entryUsdc: UNIT }))).toBe("notOwnCamp");
    expect(conversionTarget(ok({ ownCamp: false }))).toBe("notOwnCamp");
    const plan = sweep(ok({ entryUsdc: UNIT }));
    expect(plan).toEqual({ asset: "usdc", amount: UNIT });
  });

  it("sweep_never_sends_native_xlm", () => {
    // XLM alone never yields a sweep: only USDC already in the entry wallet is moved.
    expect(sweep(ok({ entryUsdc: 0n, spendableXlm: 1000n * UNIT }))).toBe("nothingToMove");
    const plan = sweep(ok({ entryUsdc: 3n * UNIT, spendableXlm: 1000n * UNIT }));
    expect(typeof plan === "object" && plan.asset).toBe("usdc");
    expect(typeof plan === "object" && plan.amount).toBe(3n * UNIT);
  });

  it("sweep needs XLM for its fee above the float", () => {
    expect(planSweep(ok({ entryUsdc: UNIT }), 0n, UNIT / 10n)).toBe("feeFloat");
  });

  it("sweep_waits_for_backup_check", () => {
    expect(sweep(ok({ nextLeaf: 1, entryUsdc: UNIT }))).toBe("backupCheck");
    expect(conversionTarget(ok({ nextLeaf: 0 }))).toBe("backupCheck");
  });

  it("sweep_allowed_after_revoke_and_restore", () => {
    // Only the mark matters: no keeper pass, any mark above 1 (a restore gap included).
    for (const nextLeaf of [2, 17, 500, 995]) {
      expect(sweep(ok({ nextLeaf, entryUsdc: UNIT }))).toEqual({ asset: "usdc", amount: UNIT });
    }
  });

  it("sweep_cap_uses_conservative_value_when_nav_unavailable", () => {
    const base = { bonds: 10n * UNIT, fuel: 2n * UNIT };
    // NAV fresh: bonds at NAV.
    expect(
      conservativeCampValue({ ...base, nav: 11_000_000n, poolQuote: 5n * UNIT, lastGoodNav: null }),
    ).toBe(13n * UNIT);
    // NAV unavailable: the higher of the pool quote and the last good NAV.
    expect(
      conservativeCampValue({
        ...base,
        nav: null,
        poolQuote: 12n * UNIT,
        lastGoodNav: 10_500_000n,
      }),
    ).toBe(14n * UNIT);
    expect(
      conservativeCampValue({ ...base, nav: null, poolQuote: 9n * UNIT, lastGoodNav: 10_500_000n }),
    ).toBe(125_000_000n);
    expect(
      conservativeCampValue({ ...base, nav: null, poolQuote: 9n * UNIT, lastGoodNav: null }),
    ).toBe(11n * UNIT);
    // Unknown is never 0: no value, no conversion, no sweep.
    expect(
      conservativeCampValue({ ...base, nav: null, poolQuote: null, lastGoodNav: null }),
    ).toBeNull();
    expect(sweep(ok({ campValue: null, entryUsdc: UNIT }))).toBe("valueUnknown");
    expect(conversionTarget(ok({ campValue: null }))).toBe("valueUnknown");
    // A camp with no bonds is worth its fuel even without any price.
    expect(
      conservativeCampValue({ bonds: 0n, fuel: 3n, nav: null, poolQuote: null, lastGoodNav: null }),
    ).toBe(3n);
  });
});

describe("exit hold", () => {
  it("sweep_never_returns_takeout_proceeds", () => {
    // Swept in at 10, taken out at 20: held until a send or an explicit move.
    const ev = holdEvidenceFromOperations([sweepIn(10), campOut(20)], ENTRY, CAMP);
    expect(ev).toEqual({ lastCampOut: 20n, lastSweepIn: 10n, lastSendOut: null });
    expect(chainHoldActive(ev)).toBe(true);
    const held = exitHoldActive(null, ev);
    expect(held).toBe(true);
    const inputs = ok({ held, entryUsdc: 28n * UNIT });
    expect(sweep(inputs)).toBe("held");
    expect(conversionTarget(inputs)).toBe("held");
    expect(
      sweepWorthTrying(
        {
          campExists: true,
          nextLeaf: 5,
          held,
          entryXlm: 50n * UNIT,
          entryUsdc: 28n * UNIT,
          fundingMinimum: 5n * UNIT,
        },
        null,
      ),
    ).toBe(false);
  });

  it("takeout_xlm_not_reconverted", () => {
    // The persisted hold (written before the take-out was submitted) holds on its own.
    const held = exitHoldActive(
      { since: 1, reason: "takeout" },
      { lastCampOut: null, lastSweepIn: null, lastSendOut: null },
    );
    expect(held).toBe(true);
    expect(conversionTarget(ok({ held }))).toBe("held");
  });

  it("exit_script_output_not_swept", () => {
    // Any asset transferred from the camp (here with no local record, as after `npm run exit`).
    const ops = [
      sweepIn(5),
      op(30, {
        asset_balance_changes: [
          { type: "transfer", from: CAMP, to: ENTRY },
          { type: "transfer", from: CAMP, to: ENTRY },
        ],
      }),
    ];
    expect(exitHoldActive(null, holdEvidenceFromOperations(ops, ENTRY, CAMP))).toBe(true);
  });

  it("send to exchange or an explicit move into camp ends the hold", () => {
    expect(
      chainHoldActive(holdEvidenceFromOperations([campOut(20), sendOut(21)], ENTRY, CAMP)),
    ).toBe(false);
    expect(
      chainHoldActive(holdEvidenceFromOperations([campOut(20), sweepIn(22)], ENTRY, CAMP)),
    ).toBe(false);
    // A later take-out starts a new hold.
    expect(
      chainHoldActive(
        holdEvidenceFromOperations([campOut(20), sendOut(21), campOut(25)], ENTRY, CAMP),
      ),
    ).toBe(true);
    // Path payments and merges out count as sends; a payment to self or to the camp does not.
    const strict = op(40, { type: "path_payment_strict_send", from: ENTRY, to: "GEX" });
    const receive = op(40, { type: "path_payment_strict_receive", from: ENTRY, to: "GEX" });
    const merge = op(40, { type: "account_merge", account: ENTRY, into: "GEX" });
    for (const end of [strict, receive, merge]) {
      expect(chainHoldActive(holdEvidenceFromOperations([campOut(20), end], ENTRY, CAMP))).toBe(
        false,
      );
    }
    const toSelf = op(40, { type: "path_payment_strict_send", from: ENTRY, to: ENTRY });
    expect(chainHoldActive(holdEvidenceFromOperations([campOut(20), toSelf], ENTRY, CAMP))).toBe(
      true,
    );
  });

  it("ignores failed transactions, other transfers and unrelated operations", () => {
    const failed = { ...campOut(20), transaction_successful: false };
    const other = op(21, { asset_balance_changes: [{ type: "mint", from: CAMP, to: ENTRY }] });
    const ev = holdEvidenceFromOperations(
      [failed, other, op(22, { type: "change_trust" }), op(23, {})],
      ENTRY,
      CAMP,
    );
    expect(ev).toEqual({ lastCampOut: null, lastSweepIn: null, lastSendOut: null });
    expect(exitHoldActive(null, ev)).toBe(false);
  });

  it("holds when the history cannot be read", () => {
    expect(exitHoldActive(null, null)).toBe(true);
  });
});

describe("when the app tries a sweep", () => {
  const state = {
    campExists: true,
    nextLeaf: 2,
    held: false,
    entryXlm: 20n * UNIT,
    entryUsdc: 0n,
    fundingMinimum: 5n * UNIT,
  };

  it("tries top-ups whenever money waits, and not again until the balances change", () => {
    expect(sweepWorthTrying(state, null)).toBe(true);
    expect(sweepWorthTrying({ ...state, entryXlm: 5n * UNIT }, null)).toBe(false);
    expect(sweepWorthTrying({ ...state, entryXlm: 1n, entryUsdc: 1n }, null)).toBe(true);
    expect(sweepWorthTrying(state, { xlm: 20n * UNIT, usdc: 0n })).toBe(false);
    expect(sweepWorthTrying(state, { xlm: 19n * UNIT, usdc: 0n })).toBe(true);
    expect(sweepWorthTrying({ ...state, campExists: false }, null)).toBe(false);
    expect(sweepWorthTrying({ ...state, nextLeaf: 1 }, null)).toBe(false);
  });
});
