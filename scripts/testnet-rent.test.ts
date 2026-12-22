/** Unit tests of `scripts/testnet-rent.ts`. No network. */
import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import { describe, expect, it } from "vitest";

import { feeOverMaximum, rentIsHigh, rentLines } from "./testnet-rent.ts";
import { RECORDED } from "./recorded.ts";

const settings = { target: 7_000_000_000n, low: -17_000n, high: 10_000n, growth: 5_000n };
const usual = { ...settings, stateSize: 6_823_500_000n };
const spike = { ...settings, stateSize: 7_150_000_000n };

/** What stellar-sdk throws for a contract call with this resource fee. */
function sdkError(resourceFee: bigint): unknown {
  try {
    new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .setSorobanData(new SorobanDataBuilder().setResourceFee(resourceFee).build())
      .addOperation(Operation.restoreFootprint({}))
      .setTimeout(30)
      .build();
  } catch (error) {
    return error;
  }
  return null;
}

describe("feeOverMaximum", () => {
  it("reads the fee from the error stellar-sdk throws", () => {
    expect(feeOverMaximum(sdkError(4_553_619_126n))).toBe(4_553_619_226n);
  });

  it("reads the message of the testnet run of 22 Dec 2026", () => {
    const message =
      "Total fee (baseFee * operations + resourceFee) exceeds the maximum uint32 value (4294967295). Got 4553619226.";
    expect(feeOverMaximum(new Error(message))).toBe(4_553_619_226n);
  });

  it("is null for every other failure", () => {
    expect(feeOverMaximum(sdkError(1_000n))).toBe(null);
    for (const error of [
      new Error("Error(Contract, #5202)"),
      new Error(
        "Total fee (baseFee * operations) exceeds the maximum uint32 value (4294967295). Got 5000000000 from baseFee=5000000000 and 1 operation(s).",
      ),
      "Total fee",
      undefined,
    ]) {
      expect(feeOverMaximum(error)).toBe(null);
    }
  });
});

describe("rentIsHigh", () => {
  it("needs the network's settings to show it", () => {
    expect(rentIsHigh(spike)).toBe(true);
    expect(rentIsHigh(usual)).toBe(false);
    // Just over the target: dearer, but no buy needs more than the maximum.
    expect(rentIsHigh({ ...settings, stateSize: 7_004_000_000n })).toBe(false);
  });
});

describe("rentLines", () => {
  it("says the buy was not made, that the code did not fail, and where a recorded run is", () => {
    const lines = rentLines(4_553_619_226n, spike, false).join("\n");
    expect(lines).toMatch(/^THE KEEPER BUY WAS NOT MADE/);
    expect(lines).toContain("very expensive for everyone; this is not a failure of the code");
    expect(lines).toContain("up to 455.3619226 XLM");
    expect(lines).toContain("7.15 GB stored, target 7.00 GB");
    expect(lines).toContain(`https://stellar.expert/explorer/testnet/tx/${RECORDED.keeperBuy}`);
  });

  it("does not deny a buy that was made", () => {
    const lines = rentLines(4_553_619_226n, spike, true).join("\n");
    expect(lines).toMatch(/^the keeper buy above was made/);
    expect(lines).not.toMatch(/not made/i);
  });
});
