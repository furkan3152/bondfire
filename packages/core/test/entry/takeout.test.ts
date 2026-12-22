import { Account, Asset, Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import {
  EXCHANGE_SEND_MIN_PERCENT,
  FEE_FLOAT,
  MemoryEntryStore,
  NothingToSendError,
  PreflightError,
  TakeOutError,
  UNIT,
  bestQuote,
  checkTakeOut,
  exchangeSendAmounts,
  exchangeSendMin,
  exitHoldActive,
  minimumBalance,
  ownerPreflight,
  planTakeOut,
  saleDecision,
  saleFloor,
  saleMinimum,
  type EntryAccount,
} from "../../src/entry/index.ts";
import { exchangeSendOperations } from "../../src/entry/wallet.ts";

const USDC = { code: "USDC", issuer: Keypair.random().publicKey() };
const USTRY = { code: "USTRY", issuer: Keypair.random().publicKey() };
const NAV = 10_834_580n; // 1.083458 USDC per USTRY, 7 decimals

const account = (over: Partial<EntryAccount> = {}): EntryAccount => ({
  xlm: 20n * UNIT,
  xlmSellingLiabilities: 0n,
  subentries: 1,
  sponsoring: 0,
  sponsored: 0,
  trustlines: [{ ...USDC, balance: 0n, authorized: true }],
  ...over,
});

describe("take-out sale minimum (decision 28, I15)", () => {
  it("is max(NAV x 0.995, quote x 0.995) on mainnet, in integers rounded down", () => {
    expect(saleFloor(1_000_000n)).toBe(995_000n);
    expect(saleFloor(1_999n)).toBe(1_989n);
    expect(() => saleFloor(-1n)).toThrow(/negative/);
    const bonds = 26n * UNIT;
    const atNav = (bonds * NAV) / UNIT; // 28.169908 USDC
    // Quote under NAV: the NAV bound wins, so a drained pool cannot set the price.
    expect(saleMinimum("mainnet", bonds, atNav - UNIT, NAV)).toEqual({
      atLeast: saleFloor(atNav),
      source: "nav",
    });
    // Quote over NAV: the quote bound wins.
    expect(saleMinimum("mainnet", bonds, atNav + UNIT, NAV)).toEqual({
      atLeast: saleFloor(atNav + UNIT),
      source: "quote",
    });
    // No quote: NAV alone.
    expect(saleMinimum("mainnet", bonds, null, NAV)).toEqual({
      atLeast: saleFloor(atNav),
      source: "nav",
    });
  });

  it("uses the quote alone on testnet (no USTRY feed)", () => {
    expect(saleMinimum("testnet", 10n * UNIT, 10n * UNIT, NAV)).toEqual({
      atLeast: 99_500_000n,
      source: "quote",
    });
    expect(saleMinimum("testnet", 10n * UNIT, null, NAV)).toEqual({
      atLeast: null,
      reason: "noQuote",
    });
  });

  it("entry_sale_waits_when_nav_unavailable", () => {
    const minimum = saleMinimum("mainnet", 10n * UNIT, 11n * UNIT, null);
    expect(minimum).toEqual({ atLeast: null, reason: "navUnavailable" });
    const plan = planTakeOut({ bonds: 10n * UNIT, fuel: 0n, asUsdc: true, minimum });
    expect(plan.sell).toBe(true);
    expect(plan.atLeast).toBeNull();
    expect(plan.noMinimum).toBe("navUnavailable");
    // Without a signed minimum nothing is sold; the tap offer is the quote less 0.5%.
    expect(saleDecision(plan.atLeast, 11n * UNIT)).toEqual({
      sell: false,
      offer: saleFloor(11n * UNIT),
    });
  });

  it("entry_sale_fallback_respects_sheet_minimum", () => {
    const atLeast = 28_250_000n;
    // At or above the sheet figure: sold with that figure as destMin / out_min,
    // never a fresh quote x 0.99 computed after the signature.
    expect(saleDecision(atLeast, 28_250_000n)).toEqual({ sell: true, outMin: atLeast });
    expect(saleDecision(atLeast, 29_000_000n)).toEqual({ sell: true, outMin: atLeast });
    // Below it: kept as USTRY, with `Sell now at $X?` at the quote less 0.5%.
    expect(saleDecision(atLeast, 28_000_000n)).toEqual({
      sell: false,
      offer: saleFloor(28_000_000n),
    });
    // No route at all: kept, and no offer to tap.
    expect(saleDecision(atLeast, null)).toEqual({ sell: false, offer: null });
    expect(saleDecision(atLeast, 0n)).toEqual({ sell: false, offer: null });
    expect(saleDecision(0n, 5n)).toEqual({ sell: false, offer: 4n });
  });

  it("quotes the better of the classic route and the pool", () => {
    expect(bestQuote(null, null)).toBeNull();
    expect(bestQuote(5n, null)).toBe(5n);
    expect(bestQuote(null, 6n)).toBe(6n);
    expect(bestQuote(5n, 6n)).toBe(6n);
  });
});

describe("take-out plan (decision 28)", () => {
  const minimum = saleMinimum("testnet", 5n * UNIT, 5n * UNIT, null);

  it("takeout_usdc_uses_one_leaf", () => {
    const plan = planTakeOut({ bonds: 5n * UNIT, fuel: 0n, asUsdc: true, minimum });
    expect(plan).toEqual({
      bonds: 5n * UNIT,
      fuel: 0n,
      sell: true,
      atLeast: saleFloor(5n * UNIT),
      noMinimum: null,
      signatures: 1,
      frozen: { bonds: 0n, fuel: 0n },
    });
  });

  it("a take-out of bonds and fuel takes two signatures; fuel needs no sale", () => {
    const both = planTakeOut({ bonds: 5n * UNIT, fuel: 2n * UNIT, asUsdc: true, minimum });
    expect(both.signatures).toBe(2);
    const fuel = planTakeOut({ bonds: 0n, fuel: 2n * UNIT, asUsdc: true, minimum });
    expect(fuel).toMatchObject({ sell: false, atLeast: null, noMinimum: null, signatures: 1 });
  });

  it("As USTRY keeps the bonds unsold", () => {
    const plan = planTakeOut({ bonds: 5n * UNIT, fuel: 0n, asUsdc: false, minimum });
    expect(plan).toMatchObject({ sell: false, atLeast: null, noMinimum: null });
  });

  it("refuses an empty camp and a camp that holds less than the sheet showed", () => {
    expect(() => planTakeOut({ bonds: 0n, fuel: 0n, asUsdc: true, minimum })).toThrow(TakeOutError);
    expect(() => planTakeOut({ bonds: -1n, fuel: 0n, asUsdc: true, minimum })).toThrow(/negative/);
    const plan = planTakeOut({ bonds: 5n * UNIT, fuel: UNIT, asUsdc: true, minimum });
    expect(() => {
      checkTakeOut(plan, 5n * UNIT, UNIT);
    }).not.toThrow();
    // More in the camp than shown is fine: only the shown amount leaves.
    expect(() => {
      checkTakeOut(plan, 9n * UNIT, 2n * UNIT);
    }).not.toThrow();
    expect(() => {
      checkTakeOut(plan, 5n * UNIT - 1n, UNIT);
    }).toThrow("The camp holds less than the sheet showed. Nothing was signed.");
    expect(() => {
      checkTakeOut(plan, 5n * UNIT, 0n);
    }).toThrow(TakeOutError);
  });

  it("takeout_resumes_pending_sale_on_unlock: the pending sale is persisted with its hold", async () => {
    const store = new MemoryEntryStore();
    expect(await store.loadHold()).toBeNull();
    await store.saveHold({
      since: 1,
      reason: "takeout",
      pendingSale: { bonds: 5n * UNIT, atLeast: 49_750_000n, baseline: 0n },
    });
    const hold = await store.loadHold();
    expect(hold?.pendingSale).toEqual({ bonds: 5n * UNIT, atLeast: 49_750_000n, baseline: 0n });
    // A pending sale is a hold: nothing is swept while it waits.
    expect(exitHoldActive(hold, { lastCampOut: null, lastSweepIn: 2n, lastSendOut: null })).toBe(
      true,
    );
  });
});

describe("pre-flight with a separate fee source (npm run exit --fee-source)", () => {
  it("checks the fee on the payer and the trustlines on the receiver", () => {
    const payer = account({ trustlines: [] });
    const receiver = account({ trustlines: [{ ...USDC, balance: 0n, authorized: true }] });
    expect(ownerPreflight(payer, UNIT, 0, [USDC], receiver)).toBeNull();
    const missing = ownerPreflight(payer, UNIT, 0, [USTRY], receiver);
    expect(missing).toBeInstanceOf(PreflightError);
    expect(missing?.reason).toBe("trustline");
    expect(ownerPreflight(payer, UNIT, 0, [USDC], null)?.reason).toBe("trustline");
    const poor = account({ xlm: minimumBalance(account()) });
    expect(ownerPreflight(poor, UNIT, 0, [USDC], receiver)?.reason).toBe("fee");
  });
});

describe("send to exchange (decision 28)", () => {
  it("entry_funds_sendable_to_exchange_before_grant: XLM above reserve and float, in every state", () => {
    // Before deploy: no trustline yet, only XLM from the exchange.
    const fresh = account({ xlm: 9n * UNIT, subentries: 0, trustlines: [] });
    const sent = exchangeSendAmounts(fresh, USDC);
    expect(sent).toEqual({ xlm: 9n * UNIT - minimumBalance(fresh) - FEE_FLOAT, usdc: 0n });
    // Held take-out proceeds: all USDC, plus XLM above the minimum balance and the float.
    const held = account({ trustlines: [{ ...USDC, balance: 28n * UNIT, authorized: true }] });
    expect(exchangeSendAmounts(held, USDC)).toEqual({
      xlm: 20n * UNIT - minimumBalance(held) - FEE_FLOAT,
      usdc: 28n * UNIT,
    });
    expect(exchangeSendAmounts(held, USDC, { xlm: false, usdc: UNIT })).toEqual({
      xlm: 0n,
      usdc: UNIT,
    });
  });

  it("never sends the reserve or the fee float, and refuses an empty send", () => {
    const poor = account({ xlm: minimumBalance(account()) + FEE_FLOAT });
    expect(() => exchangeSendAmounts(poor, USDC)).toThrow(NothingToSendError);
    expect(() => exchangeSendAmounts(null, USDC)).toThrow(NothingToSendError);
    expect(() => exchangeSendAmounts(account(), USDC, { usdc: 1n })).toThrow(/Not enough USDC/);
  });

  it("exchange_send_defaults_to_xlm: the USDC is converted in the entry wallet, the exchange gets one plain payment", () => {
    const entry = Keypair.random().publicKey();
    const destination = Keypair.random().publicKey();
    const usdc = new Asset(USDC.code, USDC.issuer);
    expect(EXCHANGE_SEND_MIN_PERCENT).toBe(98n);
    expect(exchangeSendMin(1_000_000_001n)).toBe(980_000_000n);
    const amounts = { usdc: 28n * UNIT, xlm: 5n * UNIT };
    const asXlm = exchangeSendOperations(entry, destination, amounts, usdc, {
      destMin: exchangeSendMin(300n * UNIT),
      path: [],
    });
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    });
    for (const op of asXlm) tx.addOperation(op);
    const built = tx.setTimeout(60).build();
    expect(built.operations).toHaveLength(2);
    const [path, xlm] = built.operations;
    expect(path).toMatchObject({
      type: "pathPaymentStrictSend",
      destination: entry,
      sendAmount: "28.0000000",
      destMin: "294.0000000",
    });
    // The conversion's minimum and the spare XLM, together.
    expect(xlm).toMatchObject({ type: "payment", destination, amount: "299.0000000" });
    // As USDC only by choice: a plain USDC payment.
    const asUsdc = exchangeSendOperations(entry, destination, { usdc: UNIT, xlm: 0n }, usdc, null);
    expect(asUsdc).toHaveLength(1);
  });
});
