/**
 * The sign sheet refuses what it cannot read (SPEC 5.2): a request that is
 * not a known camp call, or carries a value it cannot show, decodes to null
 * and nothing is signed.
 */
import { StrKey, nativeToScVal } from "@stellar/stellar-sdk";
import { calls, type ContractCall, type TakeOutPlan } from "@bondfire/core";
import { describe, expect, it } from "vitest";

import { decodeRequest, samePassAction } from "../src/chain/decode.ts";

const camp = StrKey.encodeContract(Buffer.alloc(32, 1));
const other = StrKey.encodeContract(Buffer.alloc(32, 2));
const entry = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));
const key = new Uint8Array(32).fill(7);
const UNIT = 10_000_000n;

const pass = (call: ContractCall) => decodeRequest({ kind: "pass", camp, call });
const plan = (p: Partial<TakeOutPlan>): TakeOutPlan => ({
  bonds: 0n,
  fuel: 0n,
  sell: false,
  atLeast: null,
  noMinimum: null,
  signatures: 1,
  frozen: { bonds: 0n, fuel: 0n },
  ...p,
});
const takeout = (p: Partial<TakeOutPlan>) =>
  decodeRequest({ kind: "takeout", camp, entry, plan: plan(p), exchange: null });

describe("decodeRequest", () => {
  it("reads a grant back from the call's XDR", () => {
    expect(pass(calls.grantKeeper(camp, key, 10n * UNIT, 2n * UNIT, 5000))).toEqual({
      kind: "grant",
      agentKey: "07".repeat(32),
      weekly: 10n * UNIT,
      maxPrice: 2n * UNIT,
      validUntil: 5000,
    });
  });

  it("reads an update and a revoke", () => {
    expect(pass(calls.updateKeeper(camp, 5n * UNIT, UNIT, 9))?.kind).toBe("update");
    expect(pass(calls.revokeKeeper(camp))).toEqual({ kind: "revoke" });
  });

  it("refuses an unknown method", () => {
    expect(pass({ ...calls.revokeKeeper(camp), method: "upgrade" })).toBeNull();
    expect(pass(calls.transfer(camp, camp, entry, UNIT))).toBeNull();
  });

  it("refuses a call to another contract", () => {
    expect(pass(calls.grantKeeper(other, key, UNIT, UNIT, 10))).toBeNull();
    expect(pass(calls.revokeKeeper(other))).toBeNull();
  });

  it("refuses extra arguments", () => {
    const grant = calls.grantKeeper(camp, key, UNIT, UNIT, 10);
    const extra = nativeToScVal(1, { type: "u32" });
    expect(pass({ ...grant, args: [...grant.args, extra] })).toBeNull();
    const update = calls.updateKeeper(camp, UNIT, UNIT, 10);
    expect(pass({ ...update, args: [...update.args, extra] })).toBeNull();
    expect(pass({ ...calls.revokeKeeper(camp), args: [extra] })).toBeNull();
  });

  it("refuses a negative amount", () => {
    expect(pass(calls.grantKeeper(camp, key, -UNIT, UNIT, 10))).toBeNull();
    expect(pass(calls.updateKeeper(camp, UNIT, -1n, 10))).toBeNull();
    expect(takeout({ bonds: -UNIT, fuel: UNIT })).toBeNull();
  });

  it("refuses a missing ledger and an empty take-out", () => {
    expect(pass(calls.updateKeeper(camp, UNIT, UNIT, 0))).toBeNull();
    expect(takeout({})).toBeNull();
  });

  it("shows a take-out plan as it is", () => {
    expect(takeout({ bonds: 9n * UNIT, sell: true, atLeast: 8n * UNIT, fuel: 0n })).toEqual({
      kind: "takeout",
      bonds: 9n * UNIT,
      fuel: null,
      to: entry,
      sale: 8n * UNIT,
      exchange: null,
    });
  });
});

describe("samePassAction", () => {
  // A pending request is stored with base64 XDR arguments, as the entry wallet keeps it.
  const stored = (call: ContractCall) => ({
    contract: call.contract,
    method: call.method,
    args: call.args.map((a) => a.toXdr("base64")),
  });

  it("finishes a pending pass of the same weekly amount (the call carries base units)", () => {
    const grant = stored(calls.grantKeeper(camp, key, 10n * UNIT, 2n * UNIT, 5000));
    expect(samePassAction(grant, camp, { revoke: false, weekly: 10n })).toBe(true);
    const update = stored(calls.updateKeeper(camp, 25n * UNIT, UNIT, 9));
    expect(samePassAction(update, camp, { revoke: false, weekly: 25n })).toBe(true);
  });

  it("refuses another amount, a revoke for a pass and the reverse", () => {
    const grant = stored(calls.grantKeeper(camp, key, 10n * UNIT, 2n * UNIT, 5000));
    expect(samePassAction(grant, camp, { revoke: false, weekly: 5n })).toBe(false);
    expect(samePassAction(grant, camp, { revoke: true })).toBe(false);
    const revoke = stored(calls.revokeKeeper(camp));
    expect(samePassAction(revoke, camp, { revoke: true })).toBe(true);
    expect(samePassAction(revoke, camp, { revoke: false, weekly: 10n })).toBe(false);
  });

  it("refuses a pending call to another camp", () => {
    const grant = stored(calls.grantKeeper(other, key, 10n * UNIT, 2n * UNIT, 5000));
    expect(samePassAction(grant, camp, { revoke: false, weekly: 10n })).toBe(false);
  });
});
