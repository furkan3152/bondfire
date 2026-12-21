/**
 * What the mainnet service's fee account may spend. Before a keeper buy is
 * signed, its maximum fee must fit under a cap on the last 24 hours and
 * leave the account above a floor. The day's spending is read from Horizon
 * (the fees charged to the account), so a restart does not reset it. A fee
 * allowed here that Horizon does not list yet is counted on top, at its
 * maximum; a restart forgets only those. When either cannot be read, nothing is signed.
 */
import {
  prepareCampCall,
  toHex,
  toUnits,
  type Chain,
  type ContractCall,
  type EntrySigner,
} from "@bondfire/core";
import type { Transaction } from "@stellar/stellar-sdk";

const DAY_MS = 24 * 3600 * 1000;
const PAGE = 200;
/** Pages of the account's transactions read for one day; more than this counts as unreadable. */
const MAX_PAGES = 5;
/** An allowed transaction not listed by then never landed: it was valid for 30 seconds. */
const UNLISTED_MS = 3600 * 1000;

export interface FeeLimits {
  /** Most the account may be charged in any 24 hours, stroops. */
  dailyCap: bigint;
  /** The balance the account never goes below, stroops. */
  floor: bigint;
}

export type FeeState = "ok" | "no_account" | "below_floor" | "daily_cap_reached" | "unreadable";

export interface FeeStatus {
  state: FeeState;
  /** Stroops; null when unknown. */
  balance: bigint | null;
  /** Charged or allowed in the last 24 hours, stroops; null when unknown. */
  spent: bigint | null;
}

/** Whether a transaction of at most `fee` stroops may be signed now. */
export function feeState(
  limits: FeeLimits,
  balance: bigint | null,
  spent: bigint,
  fee: bigint,
): FeeState {
  if (balance === null) return "no_account";
  // At exactly the floor or the cap there is nothing left for another fee.
  const least = fee > 0n ? fee : 1n;
  if (balance - least < limits.floor) return "below_floor";
  if (spent + least > limits.dailyCap) return "daily_cap_reached";
  return "ok";
}

/** One transaction as Horizon lists it for an account. */
export interface FeeRecord {
  hash: string;
  fee_account: string;
  fee_charged: string | number;
  created_at: string;
}

/** What the account paid for: the sum in stroops and the transactions. */
export interface Charged {
  sum: bigint;
  hashes: ReadonlySet<string>;
}

/**
 * The fees `account` was charged since `since` (Unix ms), from records
 * newest first; null when the list ends before reaching back that far
 * (`complete` false). Transactions other accounts paid for are not counted.
 */
export function chargedSince(
  records: readonly FeeRecord[],
  account: string,
  since: number,
  complete: boolean,
): Charged | null {
  let sum = 0n;
  const hashes = new Set<string>();
  for (const r of records) {
    const at = Date.parse(r.created_at);
    if (Number.isNaN(at)) return null;
    if (at < since) return { sum, hashes };
    if (r.fee_account !== account) continue;
    sum += BigInt(r.fee_charged);
    hashes.add(r.hash);
  }
  return complete ? { sum, hashes } : null;
}

export class FeeLimitError extends Error {
  override readonly name = "FeeLimitError";
  constructor(readonly state: FeeState) {
    super(`the fee account may not pay this: ${state}`);
  }
}

/** What the guard reads; the real one is {@link horizonFees}. */
export interface FeeReader {
  /** Stroops; null when the account does not exist. */
  balance(): Promise<bigint | null>;
  /** What the account was charged since `since` (Unix ms); null when it cannot be told. */
  chargedSince(since: number): Promise<Charged | null>;
}

export function horizonFees(chain: Chain, account: string): FeeReader {
  return {
    async balance() {
      try {
        const loaded = await chain.horizon.loadAccount(account);
        const native = loaded.balances.find((b) => b.asset_type === "native");
        return native ? toUnits(native.balance) : 0n;
      } catch (error) {
        if ((error as { response?: { status?: number } }).response?.status === 404) return null;
        throw error;
      }
    },
    async chargedSince(since) {
      const records: FeeRecord[] = [];
      let page = await chain.horizon
        .transactions()
        .forAccount(account)
        .includeFailed(true)
        .order("desc")
        .limit(PAGE)
        .call();
      for (let i = 1; ; i++) {
        records.push(...page.records);
        const last = page.records.at(-1);
        const complete = page.records.length < PAGE;
        if (complete || i === MAX_PAGES || (last && Date.parse(last.created_at) < since)) {
          return chargedSince(records, account, since, complete);
        }
        page = await page.next();
      }
    },
  };
}

export class FeeGuard {
  /** Maximum fees allowed and not yet listed by Horizon, with when (Unix ms). */
  private allowed: { hash: string; at: number; fee: bigint }[] = [];

  constructor(
    readonly limits: FeeLimits,
    private readonly reader: FeeReader,
    private readonly now: () => number = Date.now,
  ) {}

  /** The account's state for a transaction of at most `fee` stroops; never throws. */
  async status(fee = 0n): Promise<FeeStatus> {
    const now = this.now();
    try {
      const balance = await this.reader.balance();
      if (balance === null) return { state: "no_account", balance: null, spent: null };
      const charged = await this.reader.chargedSince(now - DAY_MS);
      if (charged === null) return { state: "unreadable", balance, spent: null };
      this.allowed = this.allowed.filter(
        (a) => !charged.hashes.has(a.hash) && now - a.at < UNLISTED_MS,
      );
      const spent = this.allowed.reduce((n, a) => n + a.fee, charged.sum);
      return { state: feeState(this.limits, balance, spent, fee), balance, spent };
    } catch {
      return { state: "unreadable", balance: null, spent: null };
    }
  }

  /** `prepareCampCall`, refused before the fee account signs when its fee is over a limit. */
  readonly prepare = async (
    chain: Chain,
    feePayer: string,
    call: ContractCall,
    camp: string,
    signCamp: EntrySigner,
  ): Promise<Transaction> => {
    const prepared = await prepareCampCall(chain, feePayer, call, camp, signCamp);
    await this.allow(BigInt(prepared.fee), toHex(prepared.hash()));
    return prepared;
  };

  /** Counts the transaction `hash` of at most `fee` stroops, or throws a {@link FeeLimitError}. */
  async allow(fee: bigint, hash: string): Promise<void> {
    const { state } = await this.status(fee);
    if (state !== "ok") throw new FeeLimitError(state);
    this.allowed.push({ hash, at: this.now(), fee });
  }
}
