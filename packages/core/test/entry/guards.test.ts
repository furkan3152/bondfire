import { describe, expect, it } from "vitest";

import {
  NAV_MAX_AGE,
  OwnerAuthError,
  SerialQueue,
  StellarRefusal,
  UNIT,
  checkOwnerAuth,
  freshNav,
  isPriceRefusal,
  planConfirmedSweep,
  resumeStep,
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
    expect(sendEndsHold({ usdcLeft: 0n, xlmSent: true, saleWaiting: false })).toBe(true);
    expect(sendEndsHold({ usdcLeft: 1n, xlmSent: true, saleWaiting: false })).toBe(false);
    expect(sendEndsHold({ usdcLeft: 0n, xlmSent: false, saleWaiting: false })).toBe(false);
    expect(sendEndsHold({ usdcLeft: 0n, xlmSent: true, saleWaiting: true })).toBe(false);
  });
});

describe("checkOwnerAuth (one leaf, one digest)", () => {
  const camp = "CCAMP";

  it("accepts one camp entry, with source-account entries beside it", () => {
    expect(() => {
      checkOwnerAuth([null, camp], camp);
    }).not.toThrow();
    expect(() => {
      checkOwnerAuth([], camp);
    }).not.toThrow();
  });

  it("refuses two camp entries before a leaf is reserved", () => {
    expect(() => {
      checkOwnerAuth([camp, camp], camp);
    }).toThrow("The call needs more than one camp signature. Nothing was signed.");
  });

  it("refuses an entry for another address", () => {
    expect(() => {
      checkOwnerAuth(["GOTHER"], camp);
    }).toThrow(OwnerAuthError);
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
