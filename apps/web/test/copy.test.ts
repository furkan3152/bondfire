/**
 * What the screens say and accept, where a unit test can express it: the
 * first XLM's split and what the app carries in as numbers, a failed
 * gift's line before and after sending, the gift link's address
 * checked in full, the memo kind on a receipt, a pasted PIN, arrow keys in
 * a chip group, the home line while the keeper loop runs, and "just now".
 */
import { StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { TESTNET_CONVERT_MAX, ledgerDate } from "@bondfire/core/entry";

import { CAMP_LIMIT, CARRY_MAX, ENTRY_KEEPS, FUNDING_MIN, UNIT } from "../src/chain/constants.ts";
import { campFromLink, isContractId } from "../src/gift/camp-id.ts";
import { giftFailure } from "../src/gift/failure.ts";
import { DEPLOYMENT } from "../src/env.ts";
import { pinDigits } from "../src/store/secure.ts";
import { addressParts, dayDate, nextIndex } from "../src/ui/common.tsx";
import { entryHasSpare, giftArrived, nextBuy, takenOut, woodLines } from "../src/ui/home.ts";
import { readPaused } from "../src/ui/practice.ts";
import { memoLabel } from "../src/ui/receipts.ts";
import { STRINGS as t } from "../src/ui/strings.ts";

describe("Add money: what the first XLM pay for", () => {
  it("keeps the testnet reserve and fee float in the entry wallet and spends the rest on setup", () => {
    // Two base reserves, one USDC trustline (0.5 XLM each) and the 3 XLM fee float.
    expect(ENTRY_KEEPS).toBe(45n * (UNIT / 10n));
    expect(FUNDING_MIN).toBe(6n * UNIT);
    expect(FUNDING_MIN > ENTRY_KEEPS).toBe(true);
    expect(t.firstXlm("6", "4.50")).toContain("The first 6 XLM set up the account: 4.50 XLM stay");
  });

  it("names what the practice site really carries in: $25, once, not the $100 camp limit", () => {
    expect(CAMP_LIMIT).toBe(100n * UNIT);
    expect(CARRY_MAX).toBe(TESTNET_CONVERT_MAX);
    expect(CARRY_MAX).toBe(25n * UNIT);
    const lines = woodLines(t, {
      testnet: true,
      campExists: false,
      minimum: "6",
      keeps: "4.50",
      carry: String(CARRY_MAX / UNIT),
    });
    expect(lines).toEqual([
      "Send at least 6 XLM from your exchange. No memo needed.",
      `${t.firstXlm("6", "4.50")} ${t.testFees}`,
      "On this practice site, up to $25 of the XLM above 6 becomes USDC in your account, once; the rest waits in your entry wallet.",
    ]);
    expect(lines.join(" ")).not.toContain("$100");
    expect(t.step1Test("25")).toContain(
      "up to $25 of it becomes USDC and moves into your account, once.",
    );
  });

  it("keeps the camp limit on mainnet", () => {
    expect(
      woodLines(t, {
        testnet: false,
        campExists: false,
        minimum: "8",
        keeps: "4.50",
        carry: "25",
      })[2],
    ).toBe(
      "XLM above that becomes USDC in your account, up to $25; more waits in your entry wallet as XLM, whose price moves.",
    );
    expect(t.step1("25")).toContain("up to the account limit of $25.");
  });

  it("once the camp exists, says what a new deposit does, not how the camp was set up", () => {
    const test = woodLines(t, {
      testnet: true,
      campExists: true,
      minimum: "6",
      keeps: "4.50",
      carry: "25",
    });
    expect(test).toEqual([t.laterXlmTest]);
    expect(test.join(" ")).not.toMatch(/set up the account|Send at least/);
    expect(
      woodLines(t, { testnet: false, campExists: true, minimum: "8", keeps: "4.50", carry: "25" }),
    ).toEqual([
      "XLM you add now becomes USDC in your account, up to the account limit of $25; more waits in your entry wallet as XLM, whose price moves.",
    ]);
  });
});

describe("where the key is kept", () => {
  it("calls the key file the only backup, and promises no safe storage", () => {
    for (const line of [t.saveKey1, t.openInSafari, t.openInBrowser])
      expect(line).toMatch(/only backup/);
    for (const line of [t.deviceCopy, t.openInSafari]) expect(line).toMatch(/Safari .*delete/);
    expect(`${t.openInSafari} ${t.openInBrowser}`).not.toMatch(/keep your keys safe/);
  });
});

describe("a failed gift", () => {
  it("says nothing was sent only before the signed transaction went out", () => {
    const before = giftFailure(new TypeError("Failed to fetch"), null, t);
    expect(before.text).toBe(`${t.errors.cantReach} ${t.nothingSent}`);
    expect(before.hash).toBeNull();
    expect(giftFailure(new Error("x"), null, t).text.split(t.nothingSent)).toHaveLength(2);
  });

  it("after sending, says it may have gone through and links the transaction", () => {
    for (const e of [new Error("Failed to fetch"), new Error("ended NOT_FOUND")]) {
      const after = giftFailure(e, "ab".repeat(32), t);
      expect(after.text).toBe(t.giftMaybeSent);
      expect(after.text).not.toContain(t.nothingSent);
      expect(after.text).not.toContain("account");
      expect(after.hash).toBe("ab".repeat(32));
    }
  });
});

describe("the gift link's camp address", () => {
  const camp = DEPLOYMENT.contracts.factory;

  it("accepts a contract address whose checksum is right", () => {
    expect(isContractId(camp)).toBe(true);
    for (let i = 0; i < 20; i++) {
      const bytes = Buffer.from(Array.from({ length: 32 }, (_, j) => (i * 37 + j * 11) % 256));
      expect(isContractId(StrKey.encodeContract(bytes))).toBe(true);
    }
  });

  it("refuses one changed character, an account address and anything else", () => {
    const last = camp.at(-1) === "A" ? "B" : "A";
    expect(isContractId(camp.slice(0, -1) + last)).toBe(false);
    const middle = camp[20] === "Q" ? "R" : "Q";
    expect(isContractId(camp.slice(0, 20) + middle + camp.slice(21))).toBe(false);
    expect(isContractId(DEPLOYMENT.agent.publicKey)).toBe(false);
    expect(isContractId("C".padEnd(56, "A"))).toBe(false);
    expect(isContractId("")).toBe(false);
  });

  it("reads the address from the path or the query, and nothing from a damaged link", () => {
    expect(campFromLink(`/c/${camp}`, "")).toBe(camp);
    expect(campFromLink(`/c/${camp}/`, "")).toBe(camp);
    expect(campFromLink("/gift.html", `?c=${camp}`)).toBe(camp);
    expect(campFromLink("/gift.html", `?c=${camp.slice(0, -1)}A`)).toBe(
      camp.endsWith("A") ? camp : null,
    );
    expect(campFromLink("/gift.html", "")).toBeNull();
  });
});

describe("the memo on a receipt", () => {
  it("marks a memo sent as text, and leaves an ID memo as typed", () => {
    expect(memoLabel("424242", t)).toBe("424242");
    expect(memoLabel(" 5 ", t)).toBe("5");
    expect(memoLabel("007", t)).toBe("007 (text)");
    expect(memoLabel("hello", t)).toBe("hello (text)");
    // A memo that would be refused is shown as typed; the send says why it was refused.
    expect(memoLabel("", t)).toBe("");
  });
});

describe("the PIN field", () => {
  it("keeps the first six digits of what is typed or pasted", () => {
    expect(pinDigits("my pin is 246-810 ok")).toBe("246810");
    expect(pinDigits("246 810")).toBe("246810");
    expect(pinDigits("12345678")).toBe("123456");
    expect(pinDigits("abc")).toBe("");
  });
});

describe("arrow keys in a chip group or tab list", () => {
  it("moves to the next or previous item and wraps around", () => {
    expect(nextIndex(0, 1, 3)).toBe(1);
    expect(nextIndex(2, 1, 3)).toBe(0);
    expect(nextIndex(0, -1, 3)).toBe(2);
    expect(nextIndex(-1, 1, 3)).toBeNull();
    expect(nextIndex(0, 1, 0)).toBeNull();
  });
});

describe("the home line", () => {
  const view = {
    keeper: {
      amount: 10n * UNIT,
      buys: 1,
      period: 120_960,
      maxPrice: 11_000_000n,
      validUntil: 7_000_000,
      agentKeyHash: "",
      notBefore: null,
      state: "inForce" as const,
    },
    fuel: 25n * UNIT,
    planBuys: [],
    pace: 5,
    ledger: 6_400_000,
    ledgerAt: Date.now(),
  };

  it("says the keeper is running while the service's run goes through the camps", () => {
    const soon = Date.now() + 14 * 60_000;
    expect(nextBuy(view, t, soon)).toBe(`${t.nextRun} · 14 min`);
    expect(nextBuy(view, t, soon, true)).toBe(t.keeperRunningNow);
  });

  it("asks for money when there is none, also before the pass starts", () => {
    const starts = view.ledger + 17_280 * 7;
    const waiting = {
      ...view,
      fuel: UNIT - 1n,
      keeper: { ...view.keeper, state: "notYet" as const, notBefore: starts },
    };
    const day = dayDate(ledgerDate(starts, view.ledger, view.ledgerAt, view.pace));
    expect(nextBuy(waiting, t, null)).toBe(`next buy · add money before ${day}`);
    expect(nextBuy({ ...waiting, fuel: UNIT }, t, null)).toBe(
      `next buy · ${day}, when the plan starts`,
    );
    expect(nextBuy({ ...view, fuel: 0n }, t, null)).toBe("next buy · add money");
    // Money the app is moving in is not asked for again.
    expect(nextBuy({ ...view, fuel: 0n }, t, null, false, false, true)).toBe(
      "next buy · when your money lands",
    );
  });

  it("announces no run while the service says its keeper is not buying", () => {
    const soon = Date.now() + 14 * 60_000;
    expect(readPaused({ buying: false })).toBe(true);
    // The testnet service has no such field; an unreadable reply claims nothing.
    expect(readPaused({ keeper: "fixed rule" })).toBe(false);
    expect(readPaused(null)).toBe(false);
    expect(nextBuy(view, t, soon, true, true)).toBe(`${t.nextBuy} · ${t.keeperPausedShort}`);
  });

  it("keeps the day of the next buy while a run goes", () => {
    const spent = { ...view, planBuys: [{ amount: 10n * UNIT, ledger: view.ledger - 960 }] };
    const line = nextBuy(spent, t, null, true);
    expect(line).not.toBe(t.keeperRunningNow);
    expect(line).toBe(nextBuy(spent, t, null, false));
  });

  it("names the outage from its first minute, with the age of the figures", () => {
    expect(t.updated(0)).toBe("Can't reach Stellar. Last read just now · Retry");
    expect(t.updated(3)).toBe("Can't reach Stellar. Last read 3 min ago · Retry");
  });
});

describe("addresses in a sentence", () => {
  it("are set apart in their own face, and nothing else is", () => {
    const parts = (text: string) => addressParts(text).filter((_, i) => i % 2 === 1);
    expect(parts(t.toEntryWallet("GBOZ…Z2B"))).toEqual(["GBOZ…Z2B"]);
    expect(parts(t.checkEnds("CAAI", "HP4Z"))).toEqual(["CAAI … HP4Z"]);
    expect(parts(t.campReceives("CCW6 7TSZ"))).toEqual(["CCW6 7TSZ…"]);
    expect(parts(t.goesTo("GDNF…HGG", "424242"))).toEqual(["GDNF…HGG"]);
    for (const line of [t.cantWithdraw, t.keepHolding, "Up to $2 a day", t.signedBoth])
      expect(parts(line)).toEqual([]);
  });
});

describe("money from outside and the entry wallet's spare", () => {
  it("announces a gift of a cent or more, and not right after a move this device made", () => {
    expect(giftArrived(0n, 100_000n, 120_000)).toBe(true);
    expect(giftArrived(0n, 1n, 120_000)).toBe(false);
    expect(giftArrived(0n, 99_999n, 120_000)).toBe(false);
    expect(giftArrived(0n, 10n * UNIT, 30_000)).toBe(false);
  });

  it("offers a send only when the entry wallet holds more than it keeps", () => {
    expect(entryHasSpare({ xlm: ENTRY_KEEPS, usdc: 0n, ustry: 0n }, ENTRY_KEEPS)).toBe(false);
    expect(entryHasSpare({ xlm: ENTRY_KEEPS - 200n, usdc: null, ustry: null }, ENTRY_KEEPS)).toBe(
      false,
    );
    expect(entryHasSpare({ xlm: ENTRY_KEEPS + 1n, usdc: 0n, ustry: 0n }, ENTRY_KEEPS)).toBe(true);
    expect(entryHasSpare({ xlm: 0n, usdc: 1n, ustry: 0n }, ENTRY_KEEPS)).toBe(true);
    expect(entryHasSpare({ xlm: 0n, usdc: 0n, ustry: 1n }, ENTRY_KEEPS)).toBe(true);
  });
});

describe("After a take-out that was not sent on", () => {
  const camp = { campExists: true, held: true, bonds: 0n, fuel: 0n, entry: { usdc: 249_744_290n } };

  it("says where the money is while the empty account reads $0.00", () => {
    expect(takenOut(camp)).toBe(249_744_290n);
    expect(t.inEntryNow("24.97")).toContain("not at an exchange yet");
  });

  it("says nothing about money on its way in, or while the account still holds some", () => {
    expect(takenOut({ ...camp, held: false })).toBeNull();
    expect(takenOut({ ...camp, campExists: false })).toBeNull();
    expect(takenOut({ ...camp, bonds: 100_000n })).toBeNull();
    expect(takenOut({ ...camp, fuel: 100_000n })).toBeNull();
    expect(takenOut({ ...camp, entry: { usdc: 1n } })).toBeNull();
    expect(takenOut({ ...camp, entry: { usdc: null } })).toBeNull();
  });
});
