import { Memo } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import {
  MemoError,
  TEXT_MEMO_MAX_BYTES,
  parseExchangeMemo,
  utf8Bytes,
} from "../../src/entry/index.ts";
import { toSdkMemo } from "../../src/entry/wallet.ts";

const refusal = (fn: () => unknown): MemoError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof MemoError) return error;
    throw error;
  }
  throw new Error("expected a MemoError");
};

describe("exchange memo (decision 28, I19)", () => {
  it("exchange_send_without_memo_needs_explicit_box", () => {
    const missing = refusal(() => parseExchangeMemo("", false, false));
    expect(missing.reason).toBe("missing");
    expect(missing.message).toBe("Memo missing. Nothing was sent.");
    expect(refusal(() => parseExchangeMemo("   ", false, false)).reason).toBe("missing");
    expect(parseExchangeMemo("", true, false)).toEqual({ type: "none" });
  });

  it("takeout_classic_payment_carries_memo: digits become an ID memo, the rest text", () => {
    expect(parseExchangeMemo("123456", false, false)).toEqual({ type: "id", value: "123456" });
    expect(parseExchangeMemo(" 0 ", false, false)).toEqual({ type: "id", value: "0" });
    expect(parseExchangeMemo("18446744073709551615", false, false)).toEqual({
      type: "id",
      value: "18446744073709551615",
    });
    // Over uint64, or a leading zero: kept exactly as text.
    expect(parseExchangeMemo("18446744073709551616", false, false)).toEqual({
      type: "text",
      value: "18446744073709551616",
    });
    expect(parseExchangeMemo("00123", false, false)).toEqual({ type: "text", value: "00123" });
    expect(parseExchangeMemo("ABC-123", false, false)).toEqual({ type: "text", value: "ABC-123" });
  });

  it("a ticked 'no memo' box sends no memo, even with text left in the field", () => {
    // Testnet tx 08c62a9a... carried memo 987654 while the receipt said no memo.
    expect(parseExchangeMemo("987654", true, false)).toEqual({ type: "none" });
    expect(parseExchangeMemo("ABC-123", true, false)).toEqual({ type: "none" });
    expect(parseExchangeMemo("777", true, true)).toEqual({ type: "none" });
  });

  it("refuses a text memo over 28 UTF-8 bytes instead of truncating it", () => {
    const fits = "a".repeat(TEXT_MEMO_MAX_BYTES);
    expect(parseExchangeMemo(fits, false, false)).toEqual({ type: "text", value: fits });
    const long = refusal(() => parseExchangeMemo(`${fits}b`, false, false));
    expect(long.reason).toBe("tooLong");
    expect(long.bytes).toBe(29);
    expect(long.message).toMatch(/29 bytes, at most 28\. Nothing was sent\./);
    // 15 characters but 30 bytes: counted in bytes, not characters.
    const turkish = "ğ".repeat(15);
    expect(turkish.length).toBe(15);
    expect(utf8Bytes(turkish)).toBe(30);
    expect(refusal(() => parseExchangeMemo(turkish, false, false)).reason).toBe("tooLong");
    expect(parseExchangeMemo("ğ".repeat(14), false, false).type).toBe("text");
  });

  it("exchange_send_accepts_muxed_address", () => {
    expect(parseExchangeMemo("", false, true)).toEqual({ type: "none" });
    const both = refusal(() => parseExchangeMemo("123", false, true));
    expect(both.reason).toBe("muxedHasId");
  });

  it("maps to the SDK memo without changing it", () => {
    expect(toSdkMemo({ type: "none" })).toBeUndefined();
    const id = toSdkMemo({ type: "id", value: "18446744073709551615" });
    expect(id?.type).toBe("id");
    expect(id?.value).toBe("18446744073709551615");
    const text = toSdkMemo({ type: "text", value: "ğ".repeat(14) });
    expect(text?.type).toBe("text");
    expect(text?.value?.toString()).toBe("ğ".repeat(14));
    expect(Memo.text("a".repeat(28)).type).toBe("text");
  });
});
