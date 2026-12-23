/**
 * What the mainnet service's fee account may spend. Before a keeper buy is
 * signed, its maximum fee must fit under a cap on the last 24 hours and
 * leave the account above a floor. The day's spending is read from Horizon
 * (the fees charged to the account), so a restart does not reset it. A fee
 * allowed here that Horizon does not list yet is counted on top, at its
 * maximum; a restart forgets only those. When either cannot be read, nothing is signed.
 */
import {
  LEDGERS_PER_DAY,
  prepareCampCall,
  toHex,
  toUnits,
  type Chain,
  type ContractCall,
  type EntrySigner,
} from "@bondfire/core";
import type { Transaction } from "@stellar/stellar-sdk";

const DAY_MS = 24 * 3600 * 1000;
/** Records in one Horizon answer, the most it gives. */
export const PAGE = 200;
/** Pages read at one go. With more left the day counts as unreadable, and the next status reads on. */
export const MAX_PAGES = 20;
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
  paging_token: string;
  fee_account: string;
  fee_charged: string | number;
  created_at: string;
}

/** What the account paid for: the sum in stroops and the transactions. */
export interface Charged {
  sum: bigint;
  hashes: ReadonlySet<string>;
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

/** The records of the account's transactions, strangers' included; the real one is {@link horizonFees}. */
export interface FeeSource {
  /** A paging token from before every record since `since` (Unix ms). */
  start(since: number): Promise<string>;
  /** The records after `cursor`, oldest first; fewer than {@link PAGE} when there are no more. */
  after(cursor: string): Promise<FeeRecord[]>;
}

/**
 * {@link FeeReader.chargedSince} for `account`. Anyone can send the account
 * dust, and each such transaction is one more record here. So a record is
 * read once: the account's own fees and the place reached are kept, and a
 * call that stops early (null, or an error) is carried on by the next one.
 * Overlapping calls read some records twice and count them once.
 */
export function chargedReader(account: string, source: FeeSource): FeeReader["chargedSince"] {
  const own = new Map<string, { at: number; fee: bigint }>();
  let cursor: string | null = null;
  return async (since) => {
    cursor ??= await source.start(since);
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await source.after(cursor);
      for (const r of page) {
        if (r.fee_account === account) {
          const at = Date.parse(r.created_at);
          if (Number.isNaN(at)) throw new Error("a transaction of the fee account has no date");
          own.set(r.hash, { at, fee: BigInt(r.fee_charged) });
        }
        cursor = r.paging_token;
      }
      if (page.length < PAGE) {
        for (const [hash, { at }] of own) if (at < since) own.delete(hash);
        const sum = [...own.values()].reduce((n, r) => n + r.fee, 0n);
        return { sum, hashes: new Set(own.keys()) };
      }
    }
    return null;
  };
}

export function horizonFees(chain: Chain, account: string): FeeReader {
  const { horizon } = chain;
  return {
    async balance() {
      try {
        const loaded = await horizon.loadAccount(account);
        const native = loaded.balances.find((b) => b.asset_type === "native");
        return native ? toUnits(native.balance) : 0n;
      } catch (error) {
        if ((error as { response?: { status?: number } }).response?.status === 404) return null;
        throw error;
      }
    },
    chargedSince: chargedReader(account, {
      async start(since) {
        const latest = (await horizon.ledgers().order("desc").limit(1).call()).records[0];
        // Ledgers can close faster than LEDGERS_PER_DAY says, so the close time decides.
        for (let back = LEDGERS_PER_DAY; latest !== undefined; back *= 2) {
          // A paging token holds the ledger's sequence in its upper 32 bits.
          const token = (BigInt(latest.sequence - back) << 32n).toString();
          const page = await horizon.ledgers().order("desc").cursor(token).limit(1).call();
          const ledger = page.records[0];
          if (ledger === undefined) break;
          if (Date.parse(ledger.closed_at) < since) return ledger.paging_token;
        }
        throw new Error("Horizon has no ledger that old");
      },
      async after(cursor) {
        const page = await horizon
          .transactions()
          .forAccount(account)
          .includeFailed(true)
          .order("asc")
          .cursor(cursor)
          .limit(PAGE)
          .call();
        return page.records;
      },
    }),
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
