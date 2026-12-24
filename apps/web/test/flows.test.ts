/**
 * The owner app's money and safety rules that a unit test can express:
 * failures in plain words, the price cap rounded up, dates at the
 * contracts' 5 s a ledger, the pass's state on the home line, the wait
 * between automatic steps, the receipts kept per camp, the key file's
 * checks and the stored camp record.
 */
import {
  AlreadyLandedError,
  CampAddressError,
  FeeHighError,
  FeeShortError,
  LEDGERS_PER_DAY,
  PERIOD_WEEK,
  HorizonBehindError,
  MaybeLandedError,
  NothingToSendError,
  PendingOtherCallError,
  StellarRefusal,
  TransactionFailedError,
  TransactionTimeError,
  XlmPriceError,
  calls,
  ledgerDate,
  passValidUntil,
  TakeOutError,
  planTakeOut,
} from "@bondfire/core";
import { StrKey } from "@stellar/stellar-sdk";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CampView, KeeperPass } from "../src/chain/constants.ts";
import { decodeRequest } from "../src/chain/decode.ts";
import { DEPLOYMENT } from "../src/env.ts";
import {
  entryStore,
  nextRecord,
  saveCamp,
  setCampAddress,
  type StoredCamp,
} from "../src/store/secure.ts";
import { dayDate, fullDate, priceCap, usd } from "../src/ui/common.tsx";
import { Plates } from "../src/ui/desk.tsx";
import { errorText, isNetworkFailure, quoteFailure, sendNotLanded } from "../src/ui/errors.ts";
import {
  accountFull,
  alone,
  autoBackoff,
  campValue,
  nextBuy,
  recoveryFileProblem,
} from "../src/ui/home.ts";
import { refusalCode } from "../src/ui/practice.ts";
import {
  RECEIPTS_KEPT,
  addReceipt,
  loadReceipts,
  mergeReceipts,
  receiptsForCamp,
  saveReceipts,
} from "../src/ui/receipts.ts";
import { lines } from "../src/ui/sign.tsx";
import { STRINGS as t } from "../src/ui/strings.ts";

const w = t.errors;
const UNIT = 10_000_000n;

describe("a take-out sheet without a plan", () => {
  it("says that the issuer froze the money when the camp holds nothing else, without Retry", () => {
    // What quoteTakeOut throws for a camp of 5 frozen bonds and no USDC.
    let refusal: unknown = null;
    try {
      planTakeOut({
        ...{ bonds: 0n, fuel: 0n, asUsdc: true },
        minimum: { atLeast: null, reason: "noQuote" },
        frozen: { bonds: 5n * UNIT, fuel: 0n },
      });
    } catch (e) {
      refusal = e;
    }
    expect(quoteFailure(refusal, w)).toEqual({
      text: "The issuer has frozen this money. It cannot be moved now. Nothing was signed.",
      final: true,
    });
  });

  it("calls an emptied camp empty, and does not say that nothing was signed", () => {
    // The camp is read again right after a take-out, next to its finished transactions.
    expect(quoteFailure(new TakeOutError("nothing"), w)).toEqual({
      text: "The account is empty.",
      final: true,
    });
  });

  it("offers Retry only when the camp could not be read", () => {
    expect(quoteFailure(new TypeError("Failed to fetch"), w)).toEqual({
      text: w.cantReach,
      final: false,
    });
  });
});

describe("errorText: one plain sentence per failure", () => {
  it("names a wrong device clock only when the clock is off", () => {
    expect(errorText(new TransactionTimeError("late", null, true), w)).toBe(w.clock);
    expect(errorText(new TransactionTimeError("late", null, false), w)).toBe(w.tooLate);
  });

  it("reads a network failure by its message, whatever the error class", () => {
    expect(errorText(new Error("Failed to fetch"), w)).toBe(w.cantReachSent);
    expect(errorText(new TypeError("NetworkError when attempting to fetch resource."), w)).toBe(
      w.cantReachSent,
    );
    expect(isNetworkFailure(new Error("wrapped", { cause: new TypeError("Load failed") }))).toBe(
      true,
    );
    expect(isNetworkFailure({ response: { status: 503 } })).toBe(true);
    expect(isNetworkFailure(new Error("Wrong PIN."))).toBe(false);
  });

  it("never shows a friendbot reply body", () => {
    const body =
      '429 {"type":"https://stellar.org/horizon-errors/rate_limit_exceeded","status":429}';
    expect(errorText(new Error(`friendbot failed for GABC: ${body}`), w)).toBe(w.friendbotBusy);
    expect(
      errorText(new Error("friendbot failed for GABC: 502 <html><head><title>502</title>"), w),
    ).toBe(w.friendbotDown);
  });

  it("says a send is not confirmed instead of printing its hash", () => {
    const hash = "e0ff9c98680dfb13b5eb5f1ed061a974211e6dbbe39e150aa9e6cb0b2de4edfe";
    expect(errorText(new Error(`transaction ${hash} ended NOT_FOUND`), w)).toBe(w.notConfirmed);
    expect(errorText(new Error(`send failed (TRY_AGAIN_LATER) for ${hash}`), w)).toBe(
      w.notConfirmed,
    );
    const failed = errorText(new TransactionFailedError(hash), w);
    expect(failed).not.toContain(hash);
    expect(errorText(new TransactionFailedError(hash, true), w)).toBe(w.poolMoved);
  });

  it("words a refused classic send by its operation codes", () => {
    const refusal = (ops: string[]) =>
      new StellarRefusal({ transaction: "tx_failed", operations: ops });
    expect(errorText(refusal(["op_no_trust", "op_success"]), w)).toBe(w.noTrust);
    expect(errorText(refusal(["op_no_destination", "op_no_destination"]), w)).toBe(w.noDestination);
    expect(errorText(refusal(["op_line_full"]), w)).toBe(w.lineFull);
    expect(errorText(refusal(["op_weird"]), w)).toBe(w.refused);
  });

  it("maps contract codes from a simulation, keeping an unknown code as #NNNN", () => {
    const sim = (code: number) =>
      new Error(`rejected in simulation: HostError: Error(Contract, #${String(code)})`);
    expect(errorText(sim(5305), w)).toBe(w.priceMoved);
    // A token's "no balance" names the sender's USDC only on the gift page.
    const noBalance = new Error("simulation failed: HostError: Error(Contract, #13)");
    expect(errorText(noBalance, w)).toBe(w.refusedCode(13));
    expect(errorText(noBalance, { ...w, noUsdc: t.giftNoUsdc })).toBe(t.giftNoUsdc);
    expect(errorText(sim(3002), w)).toBe(w.refusedCode(3002));
  });

  it("puts a failed transaction's code inside a full sentence that says only this step failed", () => {
    const failed = errorText(new TransactionFailedError("ab".repeat(32), false, [5309]), w);
    expect(failed).toBe(w.failedOnChain(5309));
    expect(failed).toMatch(
      /\(#5309\)\. This step moved nothing; only its fee was paid\. Try again\.$/,
    );
    expect(errorText(new TransactionFailedError("ab".repeat(32)), w)).toMatch(/Try again\.$/);
  });

  it("dates a request that is still waiting, and says a landed one landed", () => {
    const pending = new PendingOtherCallError(
      { contract: "C", method: "transfer", args: [] },
      6_400_000,
    );
    expect(errorText(pending, w, (l) => `ledger-${String(l)}`)).toBe(w.waiting("ledger-6400000"));
    expect(errorText(new AlreadyLandedError(3), w)).toBe(w.landed);
  });

  it("keeps the library's own plain sentences and hides raw text", () => {
    expect(errorText(new NothingToSendError(), w)).toBe(new NothingToSendError().message);
    expect(errorText(new Error('{"code":-32001,"message":"request too heavy"}'), w)).toBe(
      w.unknown,
    );
    expect(errorText(new Error("No route from USDC to XLM right now. Nothing was sent."), w)).toBe(
      "No route from USDC to XLM right now. Nothing was sent.",
    );
    // Developer text never reaches the owner, however short.
    for (const raw of [
      new TypeError("Cannot read properties of null (reading 'result')"),
      new Error("Request failed with status code 400"),
      new Error("Bad Request"),
      { code: -32602, message: "invalid parameters" },
      new Error("practice routes are testnet only"),
      new Error(`the RPC server does not see G${"A".repeat(55)} after friendbot funded it`),
    ]) {
      expect(errorText(raw, w)).toBe(w.unknown);
    }
    const rpc = Object.assign(new Error("the Stellar RPC server refused getLedgerEntries: {}"), {
      name: "RpcRefusedError",
    });
    expect(errorText(rpc, w)).toBe(w.busy);
  });
});

describe("failures that name what to do", () => {
  it("a fee known only after signing gives the XLM to add", () => {
    expect(errorText(new FeeShortError(130_000_000n, 80_050_000n), w)).toBe(
      "Add at least 8.01 XLM to your entry wallet for the fee, then try again. Nothing was sent.",
    );
  });

  it("a network fee that was not confirmed is named exactly, and nothing was sent", () => {
    expect(errorText(new FeeHighError(410_000_123n), w)).toBe(
      "The network fee is 41.0000123 XLM now and you did not confirm it. Nothing was sent.",
    );
    expect(errorText(new FeeHighError(410_000_123n, true), w)).toContain("Try again.");
  });

  it("an unconfirmed XLM price and a wrong camp address say so in plain words", () => {
    for (const reason of ["unavailable", "differs"] as const) {
      const text = errorText(new XlmPriceError(reason), w);
      expect(text).toBe(w.xlmPrice(reason));
      expect(text).toContain("your money stays in your entry wallet");
    }
    expect(errorText(new CampAddressError(), w)).toBe(w.wrongCamp);
  });

  it("a Horizon that stays behind is named, and a send it stopped was not sent", () => {
    expect(errorText(new HorizonBehindError(), w)).toBe(w.horizonBehind);
    expect(sendNotLanded(new HorizonBehindError())).toBe(true);
  });

  it("a lost answer never reads as nothing sent", () => {
    const cause = Object.assign(new Error("504"), { response: { status: 504 } });
    const lost = new MaybeLandedError("ab".repeat(32), { cause });
    expect(sendNotLanded(lost)).toBe(false);
    expect(errorText(lost, w)).toBe(w.cantReachSent);
    expect(sendNotLanded(new XlmPriceError("differs"))).toBe(true);
  });
});

describe("a key file opened while the app moves money", () => {
  it("is refused until the step has ended, and no step starts while one is read", async () => {
    const running = { current: true };
    let opened = 0;
    const open = () => {
      expect(running.current).toBe(true);
      opened++;
      return Promise.resolve();
    };
    expect(await alone(running, open)).toBe(false);
    expect(opened).toBe(0);
    running.current = false;
    expect(await alone(running, open)).toBe(true);
    expect(opened).toBe(1);
    await expect(alone(running, () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(running.current).toBe(false);
  });
});

describe("amounts and dates on a signing sheet", () => {
  it("shows the price cap rounded up, never below the cap the chain enforces", () => {
    expect(priceCap(11_167_060n)).toBe("1.1168");
    expect(priceCap(11_283_930n)).toBe("1.1284");
    expect(priceCap(11_280_000n)).toBe("1.1280");
    // Balances keep rounding down.
    expect(usd(11_167_060n)).toBe("1.11");
  });

  it("gives a 28-day pass the date the chain enforces, at 5 s a ledger", () => {
    const ledger = 6_361_180;
    const at = Date.UTC(2026, 11, 21, 6, 0, 0);
    const until = passValidUntil(ledger);
    expect(until - ledger).toBe(28 * LEDGERS_PER_DAY);
    const call = calls.grantKeeper(
      StrKey.encodeContract(Buffer.alloc(32, 1)),
      new Uint8Array(32),
      { amount: 10n * UNIT, buys: 1, period: PERIOD_WEEK },
      11_167_060n,
      until,
    );
    const decoded = decodeRequest({ kind: "pass", camp: call.contract, call });
    if (decoded === null) throw new Error("not decoded");
    const shown = lines(decoded, t, { ledger, ledgerAt: at, pace: 5 });
    expect(shown).toContain(t.until(fullDate(at + 28 * 86_400_000)));
    expect(shown).toContain(t.until("Jan 18, 2027"));
    expect(shown).toContain(t.paysAtMost("1.1168"));
    expect(ledgerDate(until, ledger, at)).toBe(at + 28 * 86_400_000);
  });

  it("names the day with its date, so next week's Monday never reads as today", () => {
    expect(dayDate(Date.UTC(2026, 11, 28, 12))).toMatch(/Mon.*Dec 28|Mon.*28 Dec/);
  });
});

const pass = (over: Partial<KeeperPass> = {}): KeeperPass => ({
  amount: 10n * UNIT,
  buys: 1,
  period: PERIOD_WEEK,
  maxPrice: 11_000_000n,
  validUntil: 7_000_000,
  agentKeyHash: "00",
  notBefore: 0,
  state: "inForce",
  ...over,
});
const home = (over: Partial<CampView> = {}) => ({
  keeper: pass(),
  fuel: 25n * UNIT,
  planBuys: [],
  pace: 5,
  ledger: 6_400_000,
  ledgerAt: Date.UTC(2026, 11, 21, 6),
  ...over,
});

describe("the line under the bonds", () => {
  it("says when a pass has ended, and when a pass that is not in force yet starts", () => {
    expect(nextBuy(home({ keeper: pass({ state: "ended" }) }), t, null)).toBe(
      `${t.nextBuy} · ${t.passEndedShort}`,
    );
    const starts = 6_400_000 + 7 * LEDGERS_PER_DAY;
    const line = nextBuy(home({ keeper: pass({ state: "notYet", notBefore: starts }) }), t, null);
    expect(line).toBe(`${t.nextBuy} · ${t.passStartsShort(dayDate(Date.UTC(2026, 11, 28, 6)))}`);
  });

  const on = (ledgers: number, pace = 5) =>
    dayDate(Date.UTC(2026, 11, 21, 6) + ledgers * pace * 1000);

  it("dates the next buy one period after this period's, at the measured pace", () => {
    // A buy a day ago: the next one is six days away.
    const windowBuy = 6_400_000 - LEDGERS_PER_DAY;
    const left = 6 * LEDGERS_PER_DAY;
    const planBuys = [{ amount: 10n * UNIT, ledger: windowBuy }];
    const line = (pace: number) => nextBuy(home({ planBuys, pace }), t, null);
    expect(line(5)).toBe(`${t.nextBuy} · ${on(left)}`);
    expect(line(6)).toBe(`${t.nextBuy} · ${on(left, 6)}`);
    expect(line(6)).not.toBe(line(5));
    // A smaller buy leaves the rest of the amount due: the keeper's next run can make it.
    const small = [{ amount: 4n * UNIT, ledger: windowBuy }];
    expect(nextBuy(home({ planBuys: small }), t, null)).toBe(`${t.nextBuy} · ${t.onNextRun}`);
  });

  it("says a dip can bring the second buy sooner only while it is left", () => {
    const windowBuy = 6_400_000 - LEDGERS_PER_DAY;
    const keeper = pass({ buys: 2 });
    const left = 6 * LEDGERS_PER_DAY;
    const regular = { amount: 10n * UNIT, ledger: windowBuy };
    expect(nextBuy(home({ keeper, planBuys: [regular] }), t, null)).toBe(
      `${t.nextBuy} · ${t.orOnDip(on(left))}`,
    );
    const dip = { amount: 10n * UNIT - 1n, ledger: windowBuy + 100 };
    expect(nextBuy(home({ keeper, planBuys: [regular, dip] }), t, null)).toBe(
      `${t.nextBuy} · ${on(left)}`,
    );
  });

  it("says the pass must be renewed first when it ends before the next buy", () => {
    const windowBuy = 6_400_000 - LEDGERS_PER_DAY;
    const keeper = pass({ validUntil: 6_400_000 + 5 * LEDGERS_PER_DAY });
    const planBuys = [{ amount: 10n * UNIT, ledger: windowBuy }];
    expect(nextBuy(home({ keeper, planBuys }), t, null)).toBe(
      `${t.nextBuy} · ${t.afterRenewal(on(6 * LEDGERS_PER_DAY))}`,
    );
  });

  it("asks for no money when the account is full: no more buys fit", () => {
    // Five buys of a $25 account: only bonds and a cent are left.
    const nav = { nav7: 10_845_690n, timestamp: 0 };
    const spent = { bonds: 230_107_015n, fuel: 86_598n, nav, poolPrice: 10_864_000n };
    const full = (over: Partial<CampView> = {}) => accountFull({ ...spent, ...over }, 25n * UNIT);
    expect(full()).toBe(true);
    expect(full({ nav: null })).toBe(true);
    // Room for one more buy, USDC for one more buy, or no known value: not full.
    expect(full({ bonds: 200_000_000n })).toBe(false);
    expect(full({ fuel: UNIT })).toBe(false);
    expect(full({ nav: null, poolPrice: null })).toBe(false);
    expect(full({ bonds: 0n, fuel: 0n, nav: null })).toBe(false);
  });

  it("the plate says a full account is full, whether or not XLM waits beside it", () => {
    const nav = { nav7: 10n * UNIT, timestamp: 0 };
    const view = { ...home(), camp: "CCAMP", bonds: 10n * UNIT, fuel: 0n, nav, poolPrice: null };
    const plate = (over: Partial<CampView>, moneyComing: boolean) =>
      renderToStaticMarkup(
        createElement(Plates, {
          t,
          view: { ...view, ...over } as CampView,
          nextRun: null,
          loopRunning: false,
          paused: false,
          moneyComing,
        }),
      );
    for (const coming of [true, false]) expect(plate({}, coming)).toContain(t.accountFull);
    expect(plate({ bonds: UNIT }, true)).toContain(t.moneyLands);
    expect(plate({ bonds: UNIT }, false)).toContain(t.needWood);
  });

  it("values a camp that holds only USDC without the NAV", () => {
    expect(campValue({ bonds: 0n, fuel: 25n * UNIT, nav: null })).toBe(25n * UNIT);
    expect(campValue({ bonds: UNIT, fuel: 0n, nav: null })).toBeNull();
  });
});

describe("automatic steps after a failure", () => {
  it("wait 15 s, doubling, at most 5 minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(autoBackoff)).toEqual([
      0, 15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000,
    ]);
  });
});

describe("where a failed send to an exchange leaves the money", () => {
  it("is known only when Stellar refused it or it stopped before sending", () => {
    expect(sendNotLanded(new StellarRefusal({ transaction: "tx_failed", operations: [] }))).toBe(
      true,
    );
    expect(sendNotLanded(new TransactionTimeError("late"))).toBe(true);
    expect(sendNotLanded(new Error("No route from USDC to XLM right now. Nothing was sent."))).toBe(
      true,
    );
  });

  it("is unknown when the reply was lost or the send is not confirmed", () => {
    expect(sendNotLanded(new TypeError("Failed to fetch"))).toBe(false);
    expect(sendNotLanded(Object.assign(new Error("x"), { response: { status: 504 } }))).toBe(false);
    expect(sendNotLanded(new Error("transaction ab ended NOT_FOUND"))).toBe(false);
    expect(sendNotLanded(new Error("socket hang up. Nothing was sent."))).toBe(false);
  });
});

describe("receipts on this device", () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
    };
  };
  const r = (i: number) => ({ text: `line ${String(i)}`, link: `https://x/tx/${String(i)}` });

  it("survive a reload, per camp, the last 12, newest first", () => {
    const s = store();
    let list: { text: string; link?: string }[] = [];
    for (let i = 0; i < 15; i++) list = addReceipt(list, r(i));
    saveReceipts(s, "CAMP", list);
    const back = loadReceipts(s, "CAMP");
    expect(back).toHaveLength(RECEIPTS_KEPT);
    expect(back[0]).toEqual(r(14));
    expect(loadReceipts(s, "OTHER")).toEqual([]);
  });

  it("keep only linked lines, once each, and merge with what this visit added", () => {
    expect(addReceipt([], { text: "no link" })).toEqual([]);
    expect(addReceipt([r(1)], r(1))).toEqual([r(1)]);
    expect(mergeReceipts([r(3)], [r(2), r(1)])).toEqual([r(3), r(2), r(1)]);
  });

  it("ignore a damaged or foreign stored list", () => {
    const s = store();
    s.setItem("bondfire:receipts:CAMP", '[{"text":"x","link":"javascript:alert(1)"},3]');
    expect(loadReceipts(s, "CAMP")).toEqual([]);
    s.setItem("bondfire:receipts:CAMP", "not json");
    expect(loadReceipts(s, "CAMP")).toEqual([]);
    expect(loadReceipts(null, "CAMP")).toEqual([]);
  });

  it("of one camp are never shown or kept under another", () => {
    // A restore of camp B after camp A in the same visit: A's lines are dropped.
    expect(receiptsForCamp([r(1), r(2)], "CAMP_A", "CAMP_B", [r(9)])).toEqual([r(9)]);
    // Lines added before this camp's address was known (its deploy) are kept with it.
    expect(receiptsForCamp([r(3)], null, "CAMP_B", [r(9)])).toEqual([r(3), r(9)]);
    expect(receiptsForCamp([r(3)], "CAMP_B", "CAMP_B", [r(3)])).toEqual([r(3)]);
  });
});

describe("the key file", () => {
  const good = {
    app: "bondfire",
    v: 1,
    network: "testnet",
    factory: DEPLOYMENT.contracts.factory,
    words: Array.from({ length: 24 }, () => "abandon"),
  };

  it("is checked before its words are opened", () => {
    expect(recoveryFileProblem(good)).toBeNull();
    expect(recoveryFileProblem({ ...good, app: "other" })).toBe("notAKey");
    // A key of the other site is a good key: it is not called broken.
    expect(recoveryFileProblem({ ...good, network: "mainnet" })).toBe("otherNetwork");
    expect(recoveryFileProblem({ ...good, network: "elsewhere" })).toBe("notAKey");
    expect(recoveryFileProblem({ ...good, factory: "CXYZ" })).toBe("otherDeployment");
    expect(recoveryFileProblem({ ...good, v: 2 })).toBe("damaged");
    expect(recoveryFileProblem({ ...good, words: good.words.slice(1) })).toBe("damaged");
    expect(recoveryFileProblem({ ...good, words: [] })).toBe("damaged");
    expect(recoveryFileProblem({ ...good, words: Array.from({ length: 24 }, () => 1) })).toBe(
      "damaged",
    );
  });
});

describe("the stored camp record", () => {
  const fresh = {
    network: "testnet",
    iv: new Uint8Array(12),
    sealed: new ArrayBuffer(8),
    pinSalt: new Uint8Array(16),
    pinHash: new Uint8Array(32),
  };
  const previous: StoredCamp = {
    ...fresh,
    lmsCounter: 40,
    camp: "CAMPA",
    entry: "GA",
    createdAt: 1,
    pending: { entry: null, expiredUnlanded: 2 },
    hold: { since: 1, reason: "takeout" },
  };

  it("keeps nothing of another camp's seed", () => {
    const next = nextRecord(previous, false, { ...fresh, entry: "GB" }, false, 99);
    expect(next.lmsCounter).toBe(0);
    expect(next.camp).toBeNull();
    expect(next.entry).toBe("GB");
    expect(next.pending).toBeUndefined();
    expect(next.hold).toBeUndefined();
    expect(next.createdAt).toBe(99);
  });

  it("keeps the same camp's state; a restore forgets the leaf counter", () => {
    const same = nextRecord(previous, true, fresh, false, 99);
    expect(same.lmsCounter).toBe(40);
    expect(same.camp).toBe("CAMPA");
    expect(same.hold).toEqual(previous.hold);
    expect(nextRecord(previous, true, fresh, true, 99).lmsCounter).toBeNull();
  });
});

describe("another camp's record on this device", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** IndexedDB reduced to what the store calls: one key-value object store. */
  function device(record?: StoredCamp) {
    const kv = new Map<string, unknown>(record ? [["camp:testnet", record]] : []);
    const later = (target: object, event: string) => {
      queueMicrotask(() => (target as Record<string, () => void>)[event]?.());
    };
    const db = {
      transaction: () => {
        const tx = {
          objectStore: () => ({
            get: (k: string) => {
              const r = { result: kv.get(k) };
              later(r, "onsuccess");
              return r;
            },
            put: (v: unknown, k: string) => {
              kv.set(k, v);
              later(tx, "oncomplete");
            },
          }),
        };
        return tx;
      },
    };
    vi.stubGlobal("indexedDB", {
      open: () => {
        const r = { result: db };
        later(r, "onsuccess");
        return r;
      },
    });
    return () => kv.get("camp:testnet") as StoredCamp;
  }
  const record = (entry?: string): StoredCamp => ({
    ...{ network: "testnet", iv: new Uint8Array(12), sealed: new ArrayBuffer(8) },
    ...{ pinSalt: new Uint8Array(16), pinHash: new Uint8Array(32), lmsCounter: 3, camp: null },
    createdAt: 1,
    ...(entry === undefined ? {} : { entry }),
  });

  it("gets none of this camp's leaf counter, pending entry or hold", async () => {
    const stored = device(record("GB"));
    const mine = entryStore("testnet", "GA");
    await expect(mine.reserveLeaf(() => ({ leaf: 40, reuse: false }))).rejects.toThrow(
      "no camp on this device",
    );
    await expect(mine.savePending({ entry: null, expiredUnlanded: 2 })).rejects.toThrow();
    await expect(mine.loadHold()).rejects.toThrow();
    await setCampAddress("testnet", "CAMPA", "GA");
    expect(stored()).toEqual(record("GB"));
  });

  it("says whether the browser promised to keep the key", async () => {
    const save = (persist: () => Promise<boolean>) => {
      device();
      vi.stubGlobal("navigator", { storage: { persist } });
      return saveCamp("testnet", new Uint8Array(32), "246810");
    };
    expect(await save(() => Promise.resolve(true))).toBe(true);
    expect(await save(() => Promise.resolve(false))).toBe(false);
    expect(await save(() => Promise.reject(new Error("blocked")))).toBe(false);
  });

  it("is this camp's own when the entry address matches, or was never kept", async () => {
    for (const entry of ["GA", undefined]) {
      const stored = device(record(entry));
      const mine = entryStore("testnet", "GA");
      await mine.reserveLeaf(() => ({ leaf: 4, reuse: false }));
      await mine.saveFeeNeed(130_000_000n);
      expect(stored().lmsCounter).toBe(4);
      expect(await mine.loadFeeNeed()).toBe(130_000_000n);
    }
  });
});

describe("practice refusals", () => {
  it("name a pass that is not in force by its reason", () => {
    expect(refusalCode({ error: "camp_has_no_published_keeper", reason: "not_yet_valid" })).toBe(
      "not_yet_valid",
    );
    expect(refusalCode({ error: "camp_has_no_published_keeper", reason: "no_keeper" })).toBe(
      "camp_has_no_published_keeper",
    );
    expect(t.practiceErrors["not_yet_valid"]).toBeDefined();
  });
});
