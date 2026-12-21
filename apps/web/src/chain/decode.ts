/**
 * The sign sheet's reading of a request (SPEC 5.2).
 *
 * A pass request is read back from the XDR of the call that is signed: the
 * `ContractCall` object decoded here is the same object handed to the
 * signer. A take-out is read from its plan: the entry wallet builds each
 * camp transfer from that plan and checks it against the live balances,
 * but it does not hand the calls out, so the sheet says these lines are the
 * plan. Anything that does not decode returns null, and the sheet says
 * `Can't read this request. Not signing.` Loaded with the Stellar SDK,
 * after first paint.
 */
import { TransactionBuilder, scValToNative, xdr, type Transaction } from "@stellar/stellar-sdk";
import type { ContractCall, EncodedCall, TakeOutPlan } from "@bondfire/core";
import { UNIT } from "@bondfire/core/entry";

/**
 * A request the owner signs. `notes` are lines the sheet adds under the
 * decoded ones (what else changes, read from the chain, not from the call).
 */
export type SignRequest =
  | { kind: "pass"; camp: string; call: ContractCall; notes?: string[] }
  | {
      kind: "takeout";
      camp: string;
      entry: string;
      plan: TakeOutPlan;
      exchange: { destination: string; memo: string | null } | null;
      notes?: string[];
    };

/** A stored call (base64 XDR arguments, e.g. a pending signed request) as a contract call. */
export function fromEncoded(call: EncodedCall): ContractCall {
  return {
    contract: call.contract,
    method: call.method,
    args: call.args.map((a) => xdr.ScVal.fromXdr(a, "base64")),
  };
}

export type Decoded =
  | {
      kind: "grant" | "update";
      weekly: bigint;
      maxPrice: bigint;
      validUntil: number;
      /** The keeper key hash the pass names (a grant only). */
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

const amount = (v: unknown): bigint => {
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

export function decodeRequest(req: SignRequest): Decoded | null {
  try {
    if (req.kind === "pass") {
      const { call } = req;
      if (call.contract !== req.camp) return null;
      if (call.method === "revoke_keeper")
        return call.args.length === 0 ? { kind: "revoke" } : null;
      if (call.method === "grant_keeper") {
        const [key, weekly, maxPrice, until, ...rest] = roundTrip(call);
        if (rest.length > 0) return null;
        return {
          kind: "grant",
          agentKey: hex(key),
          weekly: amount(weekly),
          maxPrice: amount(maxPrice),
          validUntil: ledger(until),
        };
      }
      if (call.method === "update_keeper") {
        const [weekly, maxPrice, until, ...rest] = roundTrip(call);
        if (rest.length > 0) return null;
        return {
          kind: "update",
          agentKey: null,
          weekly: amount(weekly),
          maxPrice: amount(maxPrice),
          validUntil: ledger(until),
        };
      }
      return null;
    }
    const { plan } = req;
    const bonds = amount(plan.bonds) > 0n ? plan.bonds : null;
    const fuel = amount(plan.fuel) > 0n ? plan.fuel : null;
    if (bonds === null && fuel === null) return null;
    return {
      kind: "takeout",
      bonds,
      fuel,
      to: req.entry,
      sale: plan.sell && plan.atLeast !== null ? amount(plan.atLeast) : null,
      exchange: req.exchange,
    };
  } catch {
    return null;
  }
}

/**
 * Whether a pending signed owner request is the pass action now asked for:
 * a revoke for a revoke, or a grant or change whose weekly limit is
 * `weekly` whole dollars (the call carries base units).
 */
export function samePassAction(
  pending: EncodedCall,
  camp: string,
  wanted: { revoke: true } | { revoke: false; weekly: bigint },
): boolean {
  const decoded = decodeRequest({ kind: "pass", camp, call: fromEncoded(pending) });
  if (decoded === null || decoded.kind === "takeout") return false;
  if (wanted.revoke) return decoded.kind === "revoke";
  return decoded.kind !== "revoke" && decoded.weekly === wanted.weekly * UNIT;
}

/** The fee of a transaction the entry wallet is about to sign, in stroops; null if unreadable. */
export function feeOf(envelope: string, passphrase: string): bigint | null {
  try {
    return BigInt((TransactionBuilder.fromXdr(envelope, passphrase) as Transaction).fee);
  } catch {
    return null;
  }
}
