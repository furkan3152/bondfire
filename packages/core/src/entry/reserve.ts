/**
 * The entry wallet's classic account and what it may spend (decision 27):
 * a conversion, a sweep or a plain XLM send never takes the account below
 * its minimum balance, `(2 + subentries) x 0.5 XLM` read from the loaded
 * account, plus `FEE_FLOAT`.
 */
import { UNIT, maxBig, toUnits } from "./units.ts";

/** The network's base reserve, 0.5 XLM. */
export const BASE_RESERVE = UNIT / 2n;
/** XLM the entry wallet keeps for owner fees (SPEC conventions). */
export const FEE_FLOAT = 3n * UNIT;
/**
 * XLM set aside from a conversion for its own fee and the sweep's Soroban
 * fee, so that both are paid without touching `FEE_FLOAT`. The sweep's
 * `USDC.transfer` cost 0.0328 XLM on testnet (measured 16 Dec).
 */
export const SWEEP_FEE_ALLOWANCE = UNIT / 10n;

/** A trustline of the entry account. */
export interface EntryTrustline {
  code: string;
  issuer: string;
  balance: bigint;
  authorized: boolean;
}

/** The entry account as loaded from Horizon, in base units. */
export interface EntryAccount {
  /** Native balance. */
  xlm: bigint;
  /** XLM locked by open offers. */
  xlmSellingLiabilities: bigint;
  subentries: number;
  sponsoring: number;
  sponsored: number;
  trustlines: EntryTrustline[];
}

/** The fields of a Horizon account record this module reads. */
export interface HorizonAccountLike {
  subentry_count: number;
  num_sponsoring?: number;
  num_sponsored?: number;
  balances: readonly {
    asset_type: string;
    balance: string;
    selling_liabilities?: string;
    asset_code?: string;
    asset_issuer?: string;
    is_authorized?: boolean;
  }[];
}

/** Reads the entry account from a Horizon account record. */
export function entryAccountFromHorizon(acc: HorizonAccountLike): EntryAccount {
  let xlm = 0n;
  let xlmSellingLiabilities = 0n;
  const trustlines: EntryTrustline[] = [];
  for (const b of acc.balances) {
    if (b.asset_type === "native") {
      xlm = toUnits(b.balance);
      xlmSellingLiabilities = toUnits(b.selling_liabilities ?? "0");
    } else if (b.asset_code !== undefined && b.asset_issuer !== undefined) {
      trustlines.push({
        code: b.asset_code,
        issuer: b.asset_issuer,
        balance: toUnits(b.balance),
        authorized: b.is_authorized !== false,
      });
    }
  }
  return {
    xlm,
    xlmSellingLiabilities,
    subentries: acc.subentry_count,
    sponsoring: acc.num_sponsoring ?? 0,
    sponsored: acc.num_sponsored ?? 0,
    trustlines,
  };
}

/** The account's minimum balance: `(2 + subentries + sponsoring - sponsored) x 0.5 XLM`. */
export function minimumBalance(acc: EntryAccount): bigint {
  const entries = 2 + acc.subentries + acc.sponsoring - acc.sponsored;
  return BigInt(Math.max(entries, 0)) * BASE_RESERVE;
}

/** XLM above the minimum balance and open offers: what can pay a fee or a new reserve. */
export function availableXlm(acc: EntryAccount): bigint {
  return maxBig(acc.xlm - minimumBalance(acc) - acc.xlmSellingLiabilities, 0n);
}

/**
 * XLM that may leave the account (converted or sent) while it keeps its
 * minimum balance, `FEE_FLOAT` and `allowance` for the fees of the step.
 */
export function spendableXlm(acc: EntryAccount, allowance: bigint): bigint {
  return maxBig(availableXlm(acc) - FEE_FLOAT - allowance, 0n);
}

/** The balance of a trustline, or null when the account has none. */
export function trustlineBalance(
  acc: EntryAccount,
  asset: { code: string; issuer: string },
): bigint | null {
  const t = acc.trustlines.find((l) => l.code === asset.code && l.issuer === asset.issuer);
  return t === undefined ? null : t.balance;
}
