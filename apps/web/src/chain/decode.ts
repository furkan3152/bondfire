/**
 * The sign sheet's reading of a request (SPEC 5.2): the owner call is built
 * with the same builders the chain code signs, encoded to XDR and decoded
 * back, so the lines shown are what the XDR says. Anything that does not
 * decode to a known camp call returns null: `Can't read this request.
 * Not signing.` Loaded with the Stellar SDK, after the first paint.
 */
import { TransactionBuilder, scValToNative, xdr, type Transaction } from "@stellar/stellar-sdk";
import { calls, fromHex, type ContractCall, type TakeOutPlan } from "@bondfire/core";

import { DEPLOYMENT } from "../env.ts";
import { campConfig } from "./camp.ts";

interface PassTerms {
  camp: string;
  weekly: bigint;
  maxPrice: bigint;
  validUntil: number;
}

export type SignRequest =
  | (PassTerms & { kind: "grant" })
  | (PassTerms & { kind: "update" })
  | { kind: "revoke"; camp: string }
  | {
      kind: "takeout";
      camp: string;
      entry: string;
      plan: TakeOutPlan;
      exchange: { destination: string; memo: string | null } | null;
    };

export type Decoded =
  | {
      kind: "grant" | "update";
      weekly: bigint;
      maxPrice: bigint;
      validUntil: number;
      /** The keeper key the pass names (a grant only). */
      agentKey: string | null;
    }
  | { kind: "revoke" }
  | {
      kind: "takeout";
      bonds: bigint | null;
      fuel: bigint | null;
      to: string;
      sale: bigint | null;
      exchange: { destination: string; memo: string | null } | null;
    };

/** Encodes a call's arguments to XDR and reads them back. */
function roundTrip(call: ContractCall): unknown[] {
  return call.args.map(
    (a): unknown => scValToNative(xdr.ScVal.fromXdr(a.toXdr("base64"), "base64")) as unknown,
  );
}

const big = (v: unknown): bigint => {
  if (typeof v !== "bigint" || v < 0n) throw new Error("not an amount");
  return v;
};
const ledger = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new Error("not a ledger");
  return v;
};
const hex = (b: unknown): string => {
  if (!(b instanceof Uint8Array)) throw new Error("not bytes");
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};

/** The transfer of `token` from the camp to the entry wallet, decoded; null when none. */
function transfer(token: string, camp: string, entry: string, amount: bigint): bigint | null {
  if (amount <= 0n) return null;
  const call = calls.transfer(token, camp, entry, amount);
  if (call.contract !== token || call.method !== "transfer") throw new Error("not a transfer");
  const [from, to, value] = roundTrip(call);
  if (from !== camp || to !== entry) throw new Error("wrong parties");
  return big(value);
}

export function decodeRequest(req: SignRequest): Decoded | null {
  try {
    if (req.kind === "revoke") {
      const call = calls.revokeKeeper(req.camp);
      if (call.contract !== req.camp || call.method !== "revoke_keeper" || call.args.length !== 0)
        return null;
      return { kind: "revoke" };
    }
    if (req.kind === "grant") {
      const call = calls.grantKeeper(
        req.camp,
        fromHex(DEPLOYMENT.agent.keyHash),
        req.weekly,
        req.maxPrice,
        req.validUntil,
      );
      if (call.contract !== req.camp || call.method !== "grant_keeper") return null;
      const [key, weekly, maxPrice, until] = roundTrip(call);
      return {
        kind: "grant",
        agentKey: hex(key),
        weekly: big(weekly),
        maxPrice: big(maxPrice),
        validUntil: ledger(until),
      };
    }
    if (req.kind === "update") {
      const call = calls.updateKeeper(req.camp, req.weekly, req.maxPrice, req.validUntil);
      if (call.contract !== req.camp || call.method !== "update_keeper") return null;
      const [weekly, maxPrice, until] = roundTrip(call);
      return {
        kind: "update",
        agentKey: null,
        weekly: big(weekly),
        maxPrice: big(maxPrice),
        validUntil: ledger(until),
      };
    }
    const { plan } = req;
    const bonds = transfer(campConfig.ustry, req.camp, req.entry, plan.bonds);
    const fuel = transfer(campConfig.usdc, req.camp, req.entry, plan.fuel);
    if (bonds === null && fuel === null) return null;
    return {
      kind: "takeout",
      bonds,
      fuel,
      to: req.entry,
      sale: plan.sell ? plan.atLeast : null,
      exchange: req.exchange,
    };
  } catch {
    return null;
  }
}

/** The fee of a transaction the entry wallet is about to sign, in stroops; null if unreadable. */
export function feeOf(envelope: string, passphrase: string): bigint | null {
  try {
    const parsed = TransactionBuilder.fromXdr(envelope, passphrase) as Transaction;
    return BigInt(parsed.fee);
  } catch {
    return null;
  }
}
