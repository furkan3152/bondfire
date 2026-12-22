import { describe, expect, it } from "vitest";

import {
  LEDGERS_PER_DAY,
  LEDGER_SECONDS,
  PASS_DAYS,
  ledgerDate,
  ledgersFor,
  measuredPace,
  passState,
  passValidUntil,
} from "../../src/entry/index.ts";

/** The vault's constants (contracts/core/vault): 7 and 31 days at 5 s a ledger. */
const VAULT_PERIOD = 120_960;
const VAULT_MAX_GRANT = 535_680;

describe("ledger time (the date shown is the date enforced)", () => {
  it("counts 5 s a ledger, as the vault's constants do", () => {
    expect(LEDGER_SECONDS).toBe(5);
    expect(LEDGERS_PER_DAY).toBe(17_280);
    expect(ledgersFor(7 * 86_400)).toBe(VAULT_PERIOD);
    expect(ledgersFor(31 * 86_400)).toBe(VAULT_MAX_GRANT);
  });

  it("a 28-day pass is 483,840 ledgers, under the vault's 31-day bound", () => {
    expect(passValidUntil(6_361_180)).toBe(6_361_180 + 483_840);
    expect(passValidUntil(0, PASS_DAYS)).toBeLessThan(VAULT_MAX_GRANT);
  });

  it("the date of valid_until is 28 days after signing, to the minute", () => {
    // A pass signed when ledger 6,361,180 closed at 21 Dec 2026 06:00 UTC.
    const signedAt = Date.UTC(2026, 11, 21, 6, 0, 0);
    const until = passValidUntil(6_361_180);
    expect(new Date(ledgerDate(until, 6_361_180, signedAt)).toISOString()).toBe(
      "2027-01-18T06:00:00.000Z",
    );
    // The old 6 s pace put 403,200 ledgers there, which the chain ends after 23.3 days.
    const oldDays = (ledgerDate(6_361_180 + 403_200, 6_361_180, signedAt) - signedAt) / 86_400_000;
    expect(oldDays).toBeCloseTo(23.33, 2);
  });

  it("uses a measured pace only when it is plausible", () => {
    const t0 = Date.UTC(2026, 11, 20);
    expect(measuredPace(1000, t0, 18_280, t0 + 86_400_000)).toBe(5);
    expect(measuredPace(1000, t0, 2000, t0 + 5_010_000)).toBeCloseTo(5.01);
    // The network may close ledgers faster one day: the dates follow it.
    expect(measuredPace(1000, t0, 18_280, t0 + 43_200_000)).toBe(2.5);
    // Too short a span, or a wrong answer, falls back to 5 s.
    expect(measuredPace(1000, t0, 1050, t0 + 900_000)).toBe(5);
    expect(measuredPace(1000, t0, 2000, t0 + 60_000_000)).toBe(5);
  });

  it("refuses a duration that is not one", () => {
    expect(() => ledgersFor(-1)).toThrow();
    expect(() => ledgersFor(Number.NaN)).toThrow();
  });
});

describe("pass state (ended, in force, not yet)", () => {
  it("follows the vault's valid_until and the swap guard's not_before", () => {
    const pass = { validUntil: 1000, notBefore: 100 };
    expect(passState(pass, 99)).toBe("notYet");
    expect(passState(pass, 100)).toBe("inForce");
    expect(passState(pass, 999)).toBe("inForce");
    // The vault refuses a buy at valid_until itself.
    expect(passState(pass, 1000)).toBe("ended");
    expect(passState({ validUntil: 1000, notBefore: null }, 5)).toBe("inForce");
    expect(passState({ validUntil: 1000, notBefore: 2000 }, 1500)).toBe("ended");
  });
});
