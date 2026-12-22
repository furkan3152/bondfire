import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { isFootprintMiss } from "../../src/chain.ts";
import { TransactionFailedError } from "../../src/entry/failure.ts";
import {
  AlreadyLandedError,
  LMS_BAND_START,
  LMS_LEAVES,
  LeafError,
  PendingEntryError,
  PendingOtherCallError,
  PreflightError,
  RESTORE_GAP_SPREAD,
  chooseOwnerLeaf,
  leafJumpBound,
  pendingAction,
  restoreLeaf,
  finishPending,
  runOwnerCall,
  sameCall,
  sameIntent,
  type EncodedCall,
  type EntryStore,
  type ExitHold,
  type LeafChoice,
  type OwnerPorts,
  type PendingEntry,
  type PendingState,
} from "../../src/entry/index.ts";
import { u32 } from "../../src/scval.ts";

const fixed = (r: number) => () => r;

describe("LMS leaf choice (SPEC 3.8, I11)", () => {
  it("restore_gap_within_jump_bound", () => {
    for (let mark = 0; mark < LMS_BAND_START; mark++) {
      for (let r = 0; r < RESTORE_GAP_SPREAD; r++) {
        const leaf = restoreLeaf(mark, fixed(r));
        expect(leaf).toBeGreaterThanOrEqual(mark);
        expect(leaf).toBeLessThanOrEqual(leafJumpBound(mark));
      }
    }
    expect(restoreLeaf(100, fixed(0))).toBe(104);
    expect(restoreLeaf(100, fixed(11))).toBe(115);
    expect(() => restoreLeaf(100, fixed(12))).toThrow(/random/);
    expect(() => restoreLeaf(100, fixed(0.5))).toThrow(/random/);
  });

  it("restore_gap_clamped_below_band", () => {
    expect(restoreLeaf(985, fixed(11))).toBe(991);
    expect(restoreLeaf(991, fixed(0))).toBe(991);
    // Inside the band: mark + 1.
    expect(restoreLeaf(992, fixed(11))).toBe(993);
    expect(chooseOwnerLeaf(null, 990, fixed(11))).toEqual({ leaf: 991, reuse: false });
  });

  it("uses max(local + 1, mark)", () => {
    expect(chooseOwnerLeaf(0, 1, fixed(0))).toEqual({ leaf: 1, reuse: false });
    expect(chooseOwnerLeaf(5, 3, fixed(0))).toEqual({ leaf: 6, reuse: false });
    expect(chooseOwnerLeaf(2, 10, fixed(0))).toEqual({ leaf: 10, reuse: false });
  });

  it("never exceeds the vault's jump bound", () => {
    expect(leafJumpBound(10)).toBe(26);
    expect(leafJumpBound(980)).toBe(991);
    expect(leafJumpBound(992)).toBe(993);
    expect(chooseOwnerLeaf(25, 10, fixed(0)).leaf).toBe(26);
    expect(() => chooseOwnerLeaf(26, 10, fixed(0))).toThrow(LeafError);
    expect(() => chooseOwnerLeaf(991, 980, fixed(0))).toThrow(/did not land/);
    // Inside the band only one leaf ahead.
    expect(chooseOwnerLeaf(992, 992, fixed(0)).leaf).toBe(993);
    expect(() => chooseOwnerLeaf(993, 992, fixed(0))).toThrow(LeafError);
    for (let mark = 0; mark < LMS_LEAVES; mark++) {
      for (const local of [null, mark - 1, mark, mark + 5, mark + 15, mark + 30]) {
        try {
          const { leaf } = chooseOwnerLeaf(local, mark, fixed(11));
          expect(leaf).toBeGreaterThanOrEqual(mark);
          expect(leaf).toBeLessThanOrEqual(leafJumpBound(mark));
          expect(leaf).toBeLessThan(LMS_LEAVES);
        } catch (error) {
          expect(error).toBeInstanceOf(LeafError);
        }
      }
    }
  });

  it("a restored device can still sign with the last leaf, which the vault accepts", () => {
    expect(chooseOwnerLeaf(null, 1022, fixed(0)).leaf).toBe(1023);
    expect(chooseOwnerLeaf(null, 1023, fixed(0))).toEqual({ leaf: 1023, reuse: false });
    expect(() => chooseOwnerLeaf(null, 1024, fixed(0))).toThrow(/no signatures left/);
  });

  it("refuses an exhausted key or a bad mark", () => {
    expect(() => chooseOwnerLeaf(1023, 1023, fixed(0))).toThrow(/no signatures left/);
    expect(() => chooseOwnerLeaf(null, 1024, fixed(0))).toThrow(/no signatures left/);
    expect(() => chooseOwnerLeaf(0, -1, fixed(0))).toThrow(/behind the chain/);
  });

  it("reuses the newest leaf only in the band, after two expired signatures", () => {
    expect(chooseOwnerLeaf(1000, 999, fixed(0), 2)).toEqual({ leaf: 1000, reuse: true });
    expect(() => chooseOwnerLeaf(1000, 999, fixed(0), 1)).toThrow(LeafError);
    // Never below the band.
    expect(() => chooseOwnerLeaf(26, 10, fixed(0), 5)).toThrow(LeafError);
  });

  it("decides what to do with a pending entry", () => {
    const p: PendingEntry = {
      leaf: 7,
      expiration: 100,
      auth: ["a"],
      call: { contract: "C", method: "m", args: [] },
    };
    expect(pendingAction(p, 90, 8)).toBe("landed");
    expect(pendingAction(p, 100, 7)).toBe("resubmit");
    expect(pendingAction(p, 101, 7)).toBe("expired");
    expect(sameCall(p.call, { contract: "C", method: "m", args: [] })).toBe(true);
    expect(sameCall(p.call, { contract: "C", method: "m", args: ["x"] })).toBe(false);
    expect(sameCall({ ...p.call, args: ["x"] }, { ...p.call, args: ["y"] })).toBe(false);
  });
});

/** An in-memory store with an event log (test double). */
class TestStore implements EntryStore {
  local: number | null = 0;
  pending: PendingState = { entry: null, expiredUnlanded: 0 };
  hold: ExitHold | null = null;
  nav: bigint | null = null;
  constructor(readonly log: string[]) {}
  reserveLeaf(choose: (local: number | null) => LeafChoice): Promise<LeafChoice> {
    const c = choose(this.local);
    this.local = c.leaf;
    this.log.push(`persist ${String(c.leaf)}`);
    return Promise.resolve(c);
  }
  loadPending() {
    return Promise.resolve(this.pending);
  }
  savePending(s: PendingState) {
    this.pending = s;
    // `*`: the entry's signature is on the ledger in a failed transaction.
    this.log.push(
      `pending ${s.entry === null ? "-" : `${String(s.entry.leaf)}${s.entry.published === true ? "*" : ""}`}`,
    );
    return Promise.resolve();
  }
  loadHold() {
    return Promise.resolve(this.hold);
  }
  saveHold(h: ExitHold | null) {
    this.hold = h;
    return Promise.resolve();
  }
  loadLastNav() {
    return Promise.resolve(this.nav);
  }
  saveLastNav(n: bigint) {
    this.nav = n;
    return Promise.resolve();
  }
  loadFeeNeed() {
    return Promise.resolve(null);
  }
  saveFeeNeed() {
    return Promise.resolve();
  }
}

const CALL: EncodedCall = { contract: "CCAMP", method: "grant_keeper", args: ["AAAA"] };
const OTHER: EncodedCall = { contract: "CCAMP", method: "revoke_keeper", args: [] };
const until = (ledger: number) => u32(ledger).toXdr("base64");
const passTo = (ledger: number): EncodedCall => ({
  contract: "CCAMP",
  method: "grant_keeper",
  args: ["AAAA", until(ledger)],
});
/** The same pass signed twice, the second time with a valid_until some minutes later. */
const PASS_V1 = passTo(484_840);
const PASS_V2 = passTo(484_876);
/** The same plan with an end date three weeks earlier. */
const PASS_SHORT = passTo(484_840 - 21 * 17_280);

/** Chain and key-worker ports driven by the test (test double). */
function ports(
  log: string[],
  over: Partial<OwnerPorts<string, string>> & { markValue?: number; ledger?: number } = {},
) {
  const state = { mark: over.markValue ?? 1, ledger: over.ledger ?? 1000 };
  const p: OwnerPorts<string, string> = {
    record: (c) => {
      log.push(`record ${c.method}`);
      return Promise.resolve({ fee: 100n, recorded: "rec" });
    },
    preflight: () => {
      log.push("preflight");
      return Promise.resolve(null);
    },
    mark: () => {
      log.push("mark");
      return Promise.resolve(state.mark);
    },
    latestLedger: () => Promise.resolve(state.ledger),
    sign: (_r, leaf) => {
      log.push(`sign ${String(leaf)}`);
      return Promise.resolve({ auth: [`auth@${String(leaf)}`], expiration: state.ledger + 36 });
    },
    submit: (c, auth) => {
      log.push(`submit ${c.method} ${auth.join(",")}`);
      state.mark += 1;
      return Promise.resolve(`hash ${c.method}`);
    },
    random: () => 0,
    confirmReuse: () => Promise.resolve(false),
    ...over,
  };
  return { p, state };
}

describe("owner call order (SPEC 3.5, 3.8, I20)", () => {
  it("lms_counter_persist_before_sign and leaf_read_from_chain_before_sign", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 1 });
    const out = await runOwnerCall(p, store, CALL);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: false, leaf: 1 });
    expect(log).toEqual([
      "record grant_keeper",
      "preflight",
      "mark",
      "persist 1",
      "sign 1",
      "pending 1",
      "submit grant_keeper auth@1",
      "pending -",
    ]);
  });

  it("no_lms_signature_when_preflight_fails", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, {
      preflight: () => Promise.resolve(new PreflightError("fee")),
    });
    await expect(runOwnerCall(p, store, CALL)).rejects.toThrow(/Add XLM to your entry wallet/);
    expect(log.some((l) => l.startsWith("persist") || l.startsWith("sign"))).toBe(false);
    expect(store.local).toBe(0);
  });

  it("takeout_checks_trustline_and_fee_before_signing", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, {
      preflight: () => Promise.resolve(new PreflightError("trustline", "USTRY")),
    });
    await expect(runOwnerCall(p, store, CALL)).rejects.toThrow(/cannot receive USTRY/);
    expect(log).toEqual(["record grant_keeper"]);
  });

  it("spends no leaf when the recording simulation rejects", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { record: () => Promise.reject(new Error("rejected in simulation")) });
    await expect(runOwnerCall(p, store, CALL)).rejects.toThrow(/simulation/);
    expect(store.local).toBe(0);
    expect(log).toEqual([]);
  });

  it("unlanded_entry_resubmitted_before_next_leaf, for the same intent only", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p, state } = ports(log, { markValue: 3 });
    // The same pass was signed at leaf 3 with an earlier valid_until and never landed.
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: PASS_V1 },
      expiredUnlanded: 0,
    };
    const out = await runOwnerCall(p, store, PASS_V2);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: true, leaf: 3 });
    expect(log).toEqual(["mark", "submit grant_keeper old@3", "pending -"]);
    expect(state.mark).toBe(4);
    expect(store.local).toBe(3);
  });

  it("refuses the same pass with another end date while the earlier one may land", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 3 });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: PASS_V1 },
      expiredUnlanded: 0,
    };
    await expect(runOwnerCall(p, store, PASS_SHORT)).rejects.toBeInstanceOf(PendingOtherCallError);
    expect(log.some((l) => l.startsWith("sign") || l.startsWith("submit"))).toBe(false);
  });

  it("refuses a different request while an earlier one may land; sends neither", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 3 });
    // A take-out transfer was signed at leaf 3; its send failed in transit.
    const transfer: EncodedCall = { contract: "CUSTRY", method: "transfer", args: ["a", "b", "c"] };
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: transfer },
      expiredUnlanded: 0,
    };
    const refused = await runOwnerCall(p, store, CALL).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PendingOtherCallError);
    expect((refused as PendingOtherCallError).pending).toEqual(transfer);
    expect((refused as PendingOtherCallError).expiration).toBe(1030);
    expect(log).toEqual(["mark"]);
    expect(store.local).toBe(3);
    expect(store.pending.entry?.call).toEqual(transfer);
    // The same transfer again is sent, once; no new leaf.
    const out = await runOwnerCall(p, store, transfer);
    expect(out).toEqual({ result: "hash transfer", resubmitted: true, leaf: 3 });
  });

  it("a request whose earlier signature landed is not signed again", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 4 });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: PASS_V1 },
      expiredUnlanded: 0,
    };
    await expect(runOwnerCall(p, store, PASS_V2)).rejects.toBeInstanceOf(AlreadyLandedError);
    expect(store.pending.entry).toBeNull();
    expect(log.some((l) => l.startsWith("sign") || l.startsWith("submit"))).toBe(false);
  });

  it("hears an entry that expired without landing", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const expired: PendingEntry[] = [];
    const { p } = ports(log, {
      markValue: 3,
      ledger: 2000,
      onExpired: (e) => {
        expired.push(e);
        return Promise.resolve();
      },
    });
    const entry = { leaf: 3, expiration: 1030, auth: ["old@3"], call: OTHER };
    store.local = 3;
    store.pending = { entry, expiredUnlanded: 0 };
    await runOwnerCall(p, store, CALL);
    expect(expired).toEqual([entry]);
  });

  it("finishes the earlier request with its own arguments, whatever was read since", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 3 });
    // A pass with a ceiling read earlier; a retry now would read another one.
    const pass: EncodedCall = {
      contract: "CCAMP",
      method: "grant_keeper",
      args: ["LIMIT", "CEIL-1", "V1"],
    };
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: pass },
      expiredUnlanded: 0,
    };
    const out = await finishPending(p, store);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: true, leaf: 3 });
    expect(log).toEqual(["mark", "submit grant_keeper old@3", "pending -"]);
    expect(store.local).toBe(3);
  });

  it("finishing signs nothing when the earlier request expired or nothing waits", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 3, ledger: 2000 });
    expect(await finishPending(p, store)).toBeNull();
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: PASS_V1 },
      expiredUnlanded: 0,
    };
    expect(await finishPending(p, store)).toBeNull();
    expect(store.pending.entry).toBeNull();
    expect(log.some((l) => l.startsWith("sign") || l.startsWith("submit"))).toBe(false);
  });

  it("sameIntent lets only a pass's valid_until differ, and only by minutes", () => {
    expect(sameIntent(PASS_V1, PASS_V2)).toBe(true);
    expect(sameIntent(PASS_V1, PASS_SHORT)).toBe(false);
    expect(sameIntent(PASS_V1, passTo(484_840 + 17_280))).toBe(false);
    expect(sameIntent(PASS_V1, { ...PASS_V2, args: ["OTHER", until(484_876)] })).toBe(false);
    // An end that cannot be read is not taken for the same one.
    expect(sameIntent(PASS_V1, { ...PASS_V2, args: ["AAAA", "V2"] })).toBe(false);
    expect(sameIntent(PASS_V1, { ...PASS_V2, method: "update_keeper" })).toBe(false);
    const t = { contract: "C", method: "transfer", args: ["a", "b", "1"] };
    expect(sameIntent(t, { ...t, args: ["a", "b", "2"] })).toBe(false);
    expect(sameIntent(t, { ...t })).toBe(true);
  });

  it("returns the resubmitted entry when it was the same call", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 3 });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: CALL },
      expiredUnlanded: 0,
    };
    const out = await runOwnerCall(p, store, CALL);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: true, leaf: 3 });
    expect(log).toEqual(["mark", "submit grant_keeper old@3", "pending -"]);
    expect(store.local).toBe(3);
  });

  it("refuses to sign anew while an unexpired entry cannot land", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, {
      markValue: 3,
      submit: () => Promise.reject(new Error("send failed")),
    });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: CALL },
      expiredUnlanded: 0,
    };
    await expect(runOwnerCall(p, store, CALL)).rejects.toBeInstanceOf(PendingEntryError);
    expect(store.local).toBe(3);
    expect(store.pending.entry?.leaf).toBe(3);
  });

  it("clears a landed entry and counts an expired one", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log, { markValue: 4, ledger: 2000 });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: OTHER },
      expiredUnlanded: 0,
    };
    await runOwnerCall(p, store, CALL);
    expect(log.slice(0, 2)).toEqual(["mark", "pending -"]);
    expect(log.some((l) => l.includes("old@3"))).toBe(false);

    const log2: string[] = [];
    const store2 = new TestStore(log2);
    const { p: p2 } = ports(log2, {
      markValue: 3,
      ledger: 2000,
      submit: () => Promise.reject(new Error("send failed")),
    });
    store2.local = 3;
    store2.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: OTHER },
      expiredUnlanded: 1,
    };
    await expect(runOwnerCall(p2, store2, CALL)).rejects.toThrow(/send failed/);
    // The expired entry was dropped (count 2), a new leaf was used and is now pending.
    expect(store2.pending).toEqual({
      entry: { leaf: 4, expiration: 2036, auth: ["auth@4"], call: CALL },
      expiredUnlanded: 2,
      publishedLeaf: null,
    });
  });

  it("failed attempts never push the leaf past the jump bound", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    let ledger = 1000;
    const { p } = ports(log, {
      markValue: 10,
      latestLedger: () => Promise.resolve(ledger),
      submit: () => Promise.reject(new Error("send failed")),
    });
    const leaves: number[] = [];
    for (let attempt = 0; attempt < 40; attempt++) {
      ledger += 100; // every earlier entry has expired
      try {
        leaves.push((await runOwnerCall(p, store, CALL)).leaf);
      } catch (error) {
        if (error instanceof LeafError) break;
      }
      if (store.local !== null) leaves.push(store.local);
    }
    expect(Math.max(...leaves)).toBeLessThanOrEqual(leafJumpBound(10));
    await expect(runOwnerCall(p, store, CALL)).rejects.toBeInstanceOf(LeafError);
  });

  it("asks before the band's last-resort reuse", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    store.local = 1000;
    store.pending = { entry: null, expiredUnlanded: 2 };
    const { p } = ports(log, { markValue: 999 });
    await expect(runOwnerCall(p, store, CALL)).rejects.toBeInstanceOf(LeafError);
    expect(log.some((l) => l.startsWith("sign"))).toBe(false);
    const { p: yes } = ports(log, { markValue: 999, confirmReuse: () => Promise.resolve(true) });
    expect((await runOwnerCall(yes, store, CALL)).leaf).toBe(1000);
  });

  it("runs onSigned after the signature and before the submit", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    const { p } = ports(log);
    await runOwnerCall(p, store, CALL, () => {
      log.push("hold");
      return Promise.resolve();
    });
    expect(log.indexOf("hold")).toBeGreaterThan(log.indexOf("sign 1"));
    expect(log.indexOf("hold")).toBeLessThan(log.indexOf("submit grant_keeper auth@1"));
  });
});

/**
 * The `error` diagnostic event of testnet transaction
 * a78b1b670885040e0f19d98630d33309ca26ce59a92dd748e51caca4a8ffebfb, as RPC
 * returned it: the pool's `get_reserves` touched a contract instance outside
 * the footprint the simulation had given (`Error(Storage, ExceededLimit)`).
 */
const FOOTPRINT_EVENT =
  "AAAAAAAAAAAAAAABonfWrhzMd+GuQmJN8MzSN7nOSxa+JZbUzWti8+PI1EcAAAACAAAAAAAAAAIAAAAPAAAABWVycm9yAAAAAAAAAgAAAAMAAAAFAAAAEAAAAAEAAAACAAAADgAAADt0cnlpbmcgdG8gYWNjZXNzIGNvbnRyYWN0IGluc3RhbmNlIG91dHNpZGUgb2YgdGhlIGZvb3RwcmludAAAAAASAAAAAVBFzV7Acpp2j9WtAlBYUt9PAo3Ogw5axSIJukhIOy8B";

/** The real event with `from` replaced by `to` (same length) in its bytes. */
function alteredEvent(from: string, to: string): xdr.DiagnosticEvent {
  const raw = Buffer.from(FOOTPRINT_EVENT, "base64");
  const at = raw.indexOf(Buffer.from(from, "hex"));
  expect(at).toBeGreaterThanOrEqual(0);
  expect(raw.lastIndexOf(Buffer.from(from, "hex"))).toBe(at);
  Buffer.from(to, "hex").copy(raw, at);
  return xdr.DiagnosticEvent.fromXdr(raw);
}
const footprintEvent = () => xdr.DiagnosticEvent.fromXdr(FOOTPRINT_EVENT, "base64");
const hexOf = (s: string) => Buffer.from(s).toString("hex");
const HASH = "a78b1b670885040e0f19d98630d33309ca26ce59a92dd748e51caca4a8ffebfb";

describe("stale footprint: one resubmission with the same signed entries", () => {
  it("recognises the testnet footprint miss and nothing else", () => {
    expect(isFootprintMiss([footprintEvent()])).toBe(true);
    expect(
      new TransactionFailedError(HASH, isFootprintMiss([footprintEvent()])).footprintMiss,
    ).toBe(true);
    expect(new TransactionFailedError(HASH, isFootprintMiss([footprintEvent()])).message).toBe(
      `transaction ${HASH} ended FAILED`,
    );
    // Error(Storage, ExceededLimit) with another message (a size limit, say).
    expect(isFootprintMiss([alteredEvent(hexOf("footprint"), hexOf("footsteps"))])).toBe(false);
    // The same message with another error code: Error(Storage, InvalidInput).
    expect(isFootprintMiss([alteredEvent("0000000300000005", "0000000300000002")])).toBe(false);
    expect(isFootprintMiss([])).toBe(false);
    expect(new TransactionFailedError(HASH).footprintMiss).toBe(false);
  });

  it("signs once, then submits the same entries again after a footprint miss", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    let submits = 0;
    const { p } = ports(log, {
      submit: (c, auth) => {
        log.push(`submit ${c.method} ${auth.join(",")}`);
        submits++;
        if (submits === 1)
          return Promise.reject(
            new TransactionFailedError(HASH, isFootprintMiss([footprintEvent()])),
          );
        return Promise.resolve(`hash ${c.method}`);
      },
    });
    const out = await runOwnerCall(p, store, CALL);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: false, leaf: 1 });
    expect(log).toEqual([
      "record grant_keeper",
      "preflight",
      "mark",
      "persist 1",
      "sign 1",
      "pending 1",
      "submit grant_keeper auth@1",
      "pending 1*",
      "submit grant_keeper auth@1",
      "pending -",
    ]);
  });

  it("retries up to three sends, pausing before each retry, and never after any other failure", async () => {
    const run = async (errors: Error[]) => {
      const log: string[] = [];
      const store = new TestStore(log);
      const { p } = ports(log, {
        submit: (c, auth) => {
          log.push(`submit ${auth.join(",")}`);
          return Promise.reject(errors.shift() ?? new Error("unexpected"));
        },
        pause: () => {
          log.push("pause");
          return Promise.resolve();
        },
      });
      const failure = await runOwnerCall(p, store, CALL).catch((e: unknown) => e);
      return { failure, log, store };
    };
    const miss = () => new TransactionFailedError(HASH, isFootprintMiss([footprintEvent()]));

    const twice = await run([miss(), miss(), miss()]);
    expect(twice.failure).toBeInstanceOf(TransactionFailedError);
    expect(twice.log.filter((l) => l.startsWith("submit"))).toEqual([
      "submit auth@1",
      "submit auth@1",
      "submit auth@1",
    ]);
    expect(twice.log.filter((l) => l.startsWith("sign"))).toEqual(["sign 1"]);
    expect(twice.log.filter((l) => l === "pause")).toHaveLength(2);
    // The signed entry stays pending: the next call resubmits it before any new leaf.
    expect(twice.store.pending.entry?.leaf).toBe(1);

    for (const other of [
      new TransactionFailedError(
        HASH,
        isFootprintMiss([alteredEvent("0000000300000005", "0000000300000002")]),
      ),
      new TransactionFailedError(HASH),
      new Error(`send failed (ERROR) for ${HASH}`),
      new Error(`transaction ${HASH} ended NOT_FOUND`),
    ]) {
      const once = await run([other]);
      expect(once.failure).toBe(other);
      expect(once.log.filter((l) => l.startsWith("submit"))).toEqual(["submit auth@1"]);
    }
  });

  it("a pending entry resubmitted after a miss is retried once with its own entries", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    let submits = 0;
    const { p } = ports(log, {
      markValue: 3,
      submit: (c, auth) => {
        log.push(`submit ${c.method} ${auth.join(",")}`);
        submits++;
        if (submits === 1)
          return Promise.reject(
            new TransactionFailedError(HASH, isFootprintMiss([footprintEvent()])),
          );
        return Promise.resolve(`hash ${c.method}`);
      },
    });
    store.local = 3;
    store.pending = {
      entry: { leaf: 3, expiration: 1030, auth: ["old@3"], call: CALL },
      expiredUnlanded: 0,
    };
    const out = await runOwnerCall(p, store, CALL);
    expect(out).toEqual({ result: "hash grant_keeper", resubmitted: true, leaf: 3 });
    expect(log).toEqual([
      "mark",
      "submit grant_keeper old@3",
      "pending 3*",
      "submit grant_keeper old@3",
      "pending -",
    ]);
  });
});

describe("a signature published by a failed transaction is never reused", () => {
  it("chooseOwnerLeaf refuses the band's reuse of a published leaf", () => {
    expect(chooseOwnerLeaf(1000, 999, fixed(0), 2)).toEqual({ leaf: 1000, reuse: true });
    expect(() => chooseOwnerLeaf(1000, 999, fixed(0), 2, 1000)).toThrow(LeafError);
    // An older published leaf does not block the reuse of a newer, unpublished one.
    expect(chooseOwnerLeaf(1000, 999, fixed(0), 2, 999)).toEqual({ leaf: 1000, reuse: true });
  });

  it("marks the pending entry on any failed transaction, and on nothing else", async () => {
    const run = async (error: Error) => {
      const log: string[] = [];
      const store = new TestStore(log);
      const { p } = ports(log, { submit: () => Promise.reject(error) });
      await runOwnerCall(p, store, CALL).catch(() => undefined);
      return store.pending.entry?.published === true;
    };
    expect(await run(new TransactionFailedError(HASH))).toBe(true);
    expect(await run(new TransactionFailedError(HASH, true))).toBe(true);
    expect(await run(new Error(`send failed (ERROR) for ${HASH}`))).toBe(false);
    expect(await run(new Error(`transaction ${HASH} ended NOT_FOUND`))).toBe(false);
  });

  it("in the band, a published entry that expires is not reused after two expiries", async () => {
    const log: string[] = [];
    const store = new TestStore(log);
    // Leaf 1000 was signed at mark 999, sent, and failed on the ledger.
    store.local = 1000;
    store.pending = {
      entry: { leaf: 1000, expiration: 1030, auth: ["old@1000"], call: CALL },
      expiredUnlanded: 1,
    };
    const { p } = ports(log, {
      markValue: 999,
      ledger: 1000,
      confirmReuse: () => Promise.resolve(true),
      submit: () => Promise.reject(new TransactionFailedError(HASH)),
    });
    await expect(runOwnerCall(p, store, CALL)).rejects.toBeInstanceOf(PendingEntryError);
    expect(store.pending.entry?.published).toBe(true);

    // It expires unlanded: the count reaches 2, but its leaf is published.
    const { p: later } = ports(log, {
      markValue: 999,
      ledger: 2000,
      confirmReuse: () => Promise.resolve(true),
    });
    await expect(runOwnerCall(later, store, CALL)).rejects.toBeInstanceOf(LeafError);
    expect(store.pending).toEqual({ entry: null, expiredUnlanded: 2, publishedLeaf: 1000 });
    expect(log.filter((l) => l.startsWith("sign"))).toEqual([]);

    // The same history without the failed transaction allows the reuse (SPEC 3.8).
    const log2: string[] = [];
    const store2 = new TestStore(log2);
    store2.local = 1000;
    store2.pending = {
      entry: { leaf: 1000, expiration: 1030, auth: ["old@1000"], call: CALL },
      expiredUnlanded: 1,
    };
    const { p: unpublished } = ports(log2, {
      markValue: 999,
      ledger: 2000,
      confirmReuse: () => Promise.resolve(true),
    });
    expect((await runOwnerCall(unpublished, store2, CALL)).leaf).toBe(1000);
  });
});
