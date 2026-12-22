import { describe, expect, it } from "vitest";

import {
  BASE_RESERVE,
  FEE_FLOAT,
  OWNER_RENT,
  PreflightError,
  UNIT,
  availableXlm,
  ceilDiv,
  entryAccountFromHorizon,
  entryTrustlineCount,
  fundingMinimum,
  fundingProgress,
  minimumBalance,
  ownerPreflight,
  percentOf,
  spendableXlm,
  toDecimal,
  toUnits,
  trustlineBalance,
  type EntryAccount,
} from "../../src/entry/index.ts";

const USDC = { code: "USDC", issuer: "GUSDCISSUER" };
const USTRY = { code: "USTRY", issuer: "GUSTRYISSUER" };

const account = (over: Partial<EntryAccount> = {}): EntryAccount => ({
  xlm: 20n * UNIT,
  xlmSellingLiabilities: 0n,
  subentries: 1,
  sponsoring: 0,
  sponsored: 0,
  trustlines: [{ ...USDC, balance: 0n, authorized: true }],
  ...over,
});

describe("integer amounts", () => {
  it("parses and prints 7-decimal amounts exactly", () => {
    expect(toUnits("12.3456789")).toBe(123_456_789n);
    expect(toUnits("5")).toBe(50_000_000n);
    expect(toUnits("0.5")).toBe(5_000_000n);
    expect(toDecimal(123_456_789n)).toBe("12.3456789");
    expect(toDecimal(1n)).toBe("0.0000001");
    expect(() => toUnits("1.00000001")).toThrow(/7-decimal/);
    expect(() => toUnits("-1")).toThrow(/7-decimal/);
    expect(() => toUnits("1e7")).toThrow(/7-decimal/);
    expect(() => toDecimal(-1n)).toThrow(/negative/);
  });

  it("rounds a percentage down and a division up", () => {
    expect(percentOf(1_000_001n, 99n)).toBe(990_000n);
    expect(ceilDiv(10n, 3n)).toBe(4n);
    expect(ceilDiv(9n, 3n)).toBe(3n);
    expect(() => percentOf(-1n, 99n)).toThrow(/negative/);
    expect(() => ceilDiv(1n, 0n)).toThrow(/ceilDiv/);
  });
});

describe("funding minimum N (decision 27)", () => {
  it("funding_minimum_n_counts_reserve_trustlines_float_and_rent", () => {
    for (const network of ["testnet", "mainnet"] as const) {
      const rent = OWNER_RENT[network];
      const exact =
        2n * BASE_RESERVE +
        BigInt(entryTrustlineCount(network)) * BASE_RESERVE +
        FEE_FLOAT +
        rent.deploy +
        rent.grant;
      const n = fundingMinimum(network);
      expect(n % UNIT).toBe(0n);
      expect(n).toBeGreaterThanOrEqual(exact);
      expect(n - exact).toBeLessThan(UNIT);
    }
    // Testnet: 1 + 0.5 (USDC) + 3 + 0.1909250 + 0.8819238 = 5.57 -> 6 XLM.
    expect(fundingMinimum("testnet")).toBe(6n * UNIT);
    // A larger measured rent raises N; the figure is never hard-coded.
    expect(fundingMinimum("testnet", { deploy: UNIT, grant: UNIT, source: "test" })).toBe(
      7n * UNIT,
    );
  });

  it("mainnet_onboarding_adds_usdc_and_ustry_trustlines", () => {
    expect(entryTrustlineCount("mainnet")).toBe(2);
    expect(entryTrustlineCount("testnet")).toBe(1);
    expect(fundingMinimum("mainnet")).toBeGreaterThan(fundingMinimum("testnet"));
  });

  it("mainnet asks for 7 XLM and covers the maximum fees of the first mainnet camp", () => {
    // 1 + 1 (USDC and USTRY) + 3 + 0.4603 + 0.5726 = 6.0329 -> 7 XLM.
    expect(fundingMinimum("mainnet")).toBe(7n * UNIT);
    // Deploy a4c3a2f3...3bc7 and grant 0c6367e6...a56d, 22 Dec 2026: their maximum fees.
    expect(OWNER_RENT.mainnet.deploy).toBeGreaterThanOrEqual(4_580_566n);
    expect(OWNER_RENT.mainnet.grant).toBeGreaterThanOrEqual(6_619_797n);
  });

  it("deploy_waits_until_balance_reaches_n", () => {
    const n = fundingMinimum("testnet");
    expect(fundingProgress(0n, n)).toEqual({ state: "waiting" });
    expect(fundingProgress(2n * UNIT, n)).toEqual({
      state: "short",
      received: 2n * UNIT,
      missing: n - 2n * UNIT,
    });
    expect(fundingProgress(n - 1n, n).state).toBe("short");
    expect(fundingProgress(n, n)).toEqual({ state: "ready" });
  });
});

describe("entry account reserve (decision 27)", () => {
  it("reads the account from a Horizon record", () => {
    const acc = entryAccountFromHorizon({
      subentry_count: 2,
      num_sponsoring: 1,
      balances: [
        { asset_type: "native", balance: "10.0000000", selling_liabilities: "1.0000000" },
        {
          asset_type: "credit_alphanum4",
          balance: "2.5000000",
          asset_code: "USDC",
          asset_issuer: "GUSDCISSUER",
          is_authorized: true,
        },
        {
          asset_type: "credit_alphanum12",
          balance: "0.0000000",
          asset_code: "USTRY",
          asset_issuer: "GUSTRYISSUER",
          is_authorized: false,
        },
        { asset_type: "liquidity_pool_shares", balance: "1.0000000" },
      ],
    });
    expect(acc.xlm).toBe(10n * UNIT);
    expect(acc.xlmSellingLiabilities).toBe(UNIT);
    expect(acc.sponsoring).toBe(1);
    expect(acc.sponsored).toBe(0);
    expect(trustlineBalance(acc, USDC)).toBe(25_000_000n);
    expect(trustlineBalance(acc, { code: "USDC", issuer: "GOTHER" })).toBeNull();
    expect(acc.trustlines.find((t) => t.code === "USTRY")?.authorized).toBe(false);
    // (2 + 2 subentries + 1 sponsoring) x 0.5 = 2.5 XLM.
    expect(minimumBalance(acc)).toBe(25_000_000n);
    expect(availableXlm(acc)).toBe(10n * UNIT - 25_000_000n - UNIT);
  });

  it("sweep_never_goes_below_reserve_plus_fee_float", () => {
    const acc = account({ xlm: 10n * UNIT, subentries: 1 });
    const min = minimumBalance(acc);
    expect(min).toBe(15_000_000n);
    const allowance = UNIT / 10n;
    const spend = spendableXlm(acc, allowance);
    expect(acc.xlm - spend).toBe(min + FEE_FLOAT + allowance);
    // Below the line: nothing is spendable, never a negative amount.
    expect(spendableXlm(account({ xlm: min + FEE_FLOAT }), allowance)).toBe(0n);
    expect(spendableXlm(account({ xlm: 0n }), 0n)).toBe(0n);
    expect(minimumBalance(account({ subentries: 0, sponsored: 5 }))).toBe(0n);
  });
});

describe("owner pre-flight (SPEC 3.5 step 4)", () => {
  it("fee_float_low_shows_add_xlm", () => {
    const min = minimumBalance(account());
    const refusal = ownerPreflight(account({ xlm: min + 100n }), 1000n, 0, []);
    expect(refusal).toBeInstanceOf(PreflightError);
    expect(refusal?.reason).toBe("fee");
    // The message names the shortfall, rounded up to a cent of an XLM: 900 stroops -> 0.01.
    expect(refusal?.message).toBe(
      "Add at least 0.01 XLM to your entry wallet. Nothing was signed.",
    );
    expect(ownerPreflight(account({ xlm: min + 1000n }), 1_500_000n, 0, [])?.message).toMatch(
      /^Add at least 0\.15 XLM /,
    );
    expect(ownerPreflight(null, 1n, 0, [])?.reason).toBe("noAccount");
    expect(ownerPreflight(account({ xlm: min + 1000n }), 1000n, 0, [])).toBeNull();
    // A new reserve counts too.
    expect(ownerPreflight(account({ xlm: min + 1000n }), 1000n, 1, [])?.reason).toBe("fee");
  });

  it("takeout_checks_trustline_and_fee_before_signing (trustline part)", () => {
    expect(ownerPreflight(account(), 1000n, 0, [USDC, USTRY])?.reason).toBe("trustline");
    const frozen = account({
      trustlines: [
        { ...USDC, balance: 0n, authorized: true },
        { ...USTRY, balance: 0n, authorized: false },
      ],
    });
    const refusal = ownerPreflight(frozen, 1000n, 0, [USDC, USTRY]);
    expect(refusal?.reason).toBe("notAuthorized");
    expect(refusal?.message).toMatch(/issuer paused this token/);
    expect(ownerPreflight(account(), 1000n, 0, [USDC])).toBeNull();
  });
});
