import { describe, expect, it } from "vitest";

import {
  NAV_MAX_AGE,
  SerialQueue,
  StellarRefusal,
  UNIT,
  XLM_PRICE_MAX_AGE,
  XlmPriceError,
  checkXlmQuote,
  freshNav,
  freshXlmPrice,
  isPriceRefusal,
  passCeiling,
  planConfirmedSweep,
  resumeStep,
  offerAtNav,
  saleOffer,
  sendEndsHold,
  type SweepInputs,
} from "../../src/entry/index.ts";

const NOW = 1_797_164_470;
const NAV = 10_834_580n;

describe("freshNav (decision 20)", () => {
  it("accepts a reading up to NAV_MAX_AGE old", () => {
    expect(freshNav({ nav7: NAV, timestamp: NOW }, NOW)).toBe(NAV);
    expect(freshNav({ nav7: NAV, timestamp: NOW - NAV_MAX_AGE }, NOW)).toBe(NAV);
  });

  it("treats an old, future-dated, zero or negative reading as unavailable", () => {
    expect(freshNav({ nav7: NAV, timestamp: NOW - NAV_MAX_AGE - 1 }, NOW)).toBeNull();
    expect(freshNav({ nav7: NAV, timestamp: NOW + 1 }, NOW)).toBeNull();
    expect(freshNav({ nav7: 0n, timestamp: NOW }, NOW)).toBeNull();
    expect(freshNav({ nav7: -1n, timestamp: NOW }, NOW)).toBeNull();
    expect(freshNav({ nav7: NAV, timestamp: Number.NaN }, NOW)).toBeNull();
  });
});

describe("an offer against the NAV", () => {
  const offer = (atLeast: bigint) => ({ bonds: 20n * UNIT, atLeast });
  const NAV = 10_845_000n; // 20 bonds are worth $21.69

  it("says what the bonds are worth, and when $X is more than 2% under it", () => {
    expect(offerAtNav(offer(99_500_000n), NAV)).toEqual({ worth: 216_900_000n, below: true });
    expect(offerAtNav(offer(212_562_000n), NAV)?.below).toBe(false); // 2% exactly
    expect(offerAtNav(offer(212_561_999n), NAV)?.below).toBe(true);
    expect(offerAtNav(offer(99_500_000n), null)).toBeNull();
  });
});

describe("saleOffer (Sell now at $X?)", () => {
  it("carries the bonds it was priced for", () => {
    expect(saleOffer(UNIT, 1_080_000n)).toEqual({ bonds: UNIT, atLeast: 1_074_600n });
  });

  it("returns no offer without a quote", () => {
    expect(saleOffer(UNIT, null)).toBeNull();
    expect(saleOffer(UNIT, 0n)).toBeNull();
  });
});

describe("planConfirmedSweep (Move $X into camp)", () => {
  const inputs: SweepInputs = {
    network: "testnet",
    cap: 100n * UNIT,
    held: false,
    nextLeaf: 5,
    ownCamp: true,
    campValue: 90n * UNIT,
    entryUsdc: 8n * UNIT,
    spendableXlm: 40n * UNIT,
  };
  const fee = UNIT / 10n;

  it("moves at most the confirmed $X", () => {
    expect(planConfirmedSweep(inputs, 5n * UNIT, UNIT, fee)).toEqual({
      asset: "usdc",
      amount: 5n * UNIT,
    });
  });

  it("never more than the room under the cap or the USDC held", () => {
    expect(planConfirmedSweep({ ...inputs, campValue: 97n * UNIT }, 5n * UNIT, UNIT, fee)).toEqual({
      asset: "usdc",
      amount: 3n * UNIT,
    });
    expect(planConfirmedSweep({ ...inputs, entryUsdc: 2n * UNIT }, 5n * UNIT, UNIT, fee)).toEqual({
      asset: "usdc",
      amount: 2n * UNIT,
    });
  });

  it("moves nothing for a zero confirmation or over the cap", () => {
    expect(planConfirmedSweep(inputs, 0n, UNIT, fee)).toBe("nothingToMove");
    expect(planConfirmedSweep({ ...inputs, campValue: 100n * UNIT }, 5n * UNIT, UNIT, fee)).toBe(
      "overCap",
    );
  });
});

describe("resumeStep (pending sale on unlock)", () => {
  const p = { bonds: UNIT, atLeast: 995_000n, baseline: 100n * UNIT };

  it("sells only once the transfer's bonds are above the earlier balance", () => {
    expect(resumeStep(p, 101n * UNIT, false)).toBe("sell");
    expect(resumeStep(p, 100n * UNIT, false)).toBe("drop");
  });

  it("waits while the transfer is still a pending signed entry", () => {
    expect(resumeStep(p, 100n * UNIT, true)).toBe("wait");
  });
});

describe("isPriceRefusal (classic sale)", () => {
  it("is true only for a refusal on price", () => {
    for (const code of ["op_under_dest_min", "op_too_few_offers", "op_over_source_max"]) {
      expect(
        isPriceRefusal(new StellarRefusal({ transaction: "tx_failed", operations: [code] })),
      ).toBe(true);
    }
  });

  it("is false for a timeout, another code or no operation code", () => {
    expect(isPriceRefusal(Object.assign(new Error("504"), { response: { status: 504 } }))).toBe(
      false,
    );
    expect(
      isPriceRefusal(
        new StellarRefusal({ transaction: "tx_failed", operations: ["op_underfunded"] }),
      ),
    ).toBe(false);
    expect(isPriceRefusal(new StellarRefusal({ transaction: "tx_bad_seq" }))).toBe(false);
    expect(
      isPriceRefusal(
        new StellarRefusal({
          transaction: "tx_failed",
          operations: ["op_under_dest_min", "op_no_trust"],
        }),
      ),
    ).toBe(false);
  });
});

describe("sendEndsHold (Send to exchange)", () => {
  it("ends the hold only when nothing it held is left", () => {
    const none = { usdcLeft: 0n, bondsLeft: 0n };
    expect(sendEndsHold({ ...none, xlmSent: true, saleWaiting: false })).toBe(true);
    expect(sendEndsHold({ ...none, usdcLeft: 1n, xlmSent: true, saleWaiting: false })).toBe(false);
    expect(sendEndsHold({ ...none, bondsLeft: 1n, xlmSent: true, saleWaiting: false })).toBe(false);
    expect(sendEndsHold({ ...none, xlmSent: false, saleWaiting: false })).toBe(false);
    expect(sendEndsHold({ ...none, xlmSent: true, saleWaiting: true })).toBe(false);
  });
});

describe("a quote against the second XLM price", () => {
  const PRICE = 1_102_789n; // 0.1102789 USD, 7 decimals

  it("accepts a quote within 3% either way and refuses one further off", () => {
    const usdc = (percent: bigint) => (100n * PRICE * percent) / 100n;
    for (const percent of [97n, 100n, 103n]) {
      expect(() => {
        checkXlmQuote(100n * UNIT, usdc(percent), PRICE);
      }).not.toThrow();
    }
    for (const percent of [50n, 96n, 104n]) {
      expect(() => {
        checkXlmQuote(100n * UNIT, usdc(percent), PRICE);
      }).toThrow("Two sources disagree on the XLM price. Nothing was converted or sent.");
    }
  });

  it("refuses without a price, and does not use an old, future or zero one", () => {
    expect(() => {
      checkXlmQuote(UNIT, PRICE, null);
    }).toThrow(XlmPriceError);
    const at = (timestamp: number, nav7 = PRICE) => freshXlmPrice({ nav7, timestamp }, NOW);
    expect(at(NOW - XLM_PRICE_MAX_AGE)).toBe(PRICE);
    expect(at(NOW + 30)).toBe(PRICE); // this side's clock errs early
    expect(at(NOW - XLM_PRICE_MAX_AGE - 1)).toBeNull();
    expect(at(NOW + 3_600)).toBeNull();
    expect(at(NOW, 0n)).toBeNull();
    expect(at(Number.NaN)).toBeNull();
  });
});

describe("passCeiling (the price a keeper's pass allows)", () => {
  it("is 3% over the lower of the pool's price and the NAV", () => {
    expect(passCeiling(10_829_800n, 10_843_500n)).toEqual({ ceiling: 11_154_694n, warn: null });
    // A pool pushed up 10%: the pass follows the NAV, and the owner is told.
    expect(passCeiling(11_927_850n, 10_843_500n)).toEqual({
      ceiling: 11_168_805n,
      warn: "poolOff",
    });
    expect(passCeiling(10_000_000n, 10_843_500n)).toEqual({
      ceiling: 10_300_000n,
      warn: "poolOff",
    });
  });

  it("says when there is no NAV to compare with", () => {
    expect(passCeiling(10_000_000n, null)).toEqual({ ceiling: 10_300_000n, warn: "noNav" });
  });
});

describe("SerialQueue", () => {
  it("runs tasks one after another, also after a failure", async () => {
    const q = new SerialQueue();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const a = q.run(async () => {
      order.push("a start");
      await gate;
      order.push("a end");
      throw new Error("a failed");
    });
    const b = q.run(() => {
      order.push("b");
      return Promise.resolve(2);
    });
    await Promise.resolve();
    expect(order).toEqual(["a start"]);
    release();
    await expect(a).rejects.toThrow("a failed");
    expect(await b).toBe(2);
    expect(order).toEqual(["a start", "a end", "b"]);
  });
});
