/** Helpers to build contract values the way `#[contracttype]` encodes them. */
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** A `#[contracttype]` struct: a map with symbol keys sorted by name. */
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => {
        const val = fields[name];
        if (val === undefined) throw new Error(`field ${name} has no value`);
        return new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val });
      }),
  );
}

export const addr = (a: string): xdr.ScVal => new Address(a).toScVal();
export const u32 = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);
export const i128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });
export const u128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "u128" });
export const bytes = (b: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(b);
export const str = (s: string): xdr.ScVal => nativeToScVal(s, { type: "string" });
export const vec = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);
