/**
 * What the entry wallet keeps on the device between runs. The web app
 * implements it on IndexedDB (under a Web Lock for the leaf counter); a
 * script can keep it in a file.
 */
import type { ExitHold } from "./hold.ts";
import type { LeafChoice, PendingEntry } from "./leaf.ts";

export interface PendingState {
  entry: PendingEntry | null;
  /** Consecutive owner signatures that never landed and expired. */
  expiredUnlanded: number;
  /**
   * The leaf of the newest expired entry whose signature reached the ledger
   * in a failed transaction; the band's last-resort reuse refuses it.
   * Absent in states saved before this field existed.
   */
  publishedLeaf?: number | null;
}

export interface EntryStore {
  /**
   * Runs `choose` with the persisted leaf counter (null after a restore)
   * and persists the chosen leaf as the new counter before returning, under
   * a lock, so a leaf is never handed out twice.
   */
  reserveLeaf(choose: (local: number | null) => LeafChoice): Promise<LeafChoice>;
  loadPending(): Promise<PendingState>;
  savePending(state: PendingState): Promise<void>;
  loadHold(): Promise<ExitHold | null>;
  saveHold(hold: ExitHold | null): Promise<void>;
  /** The last fresh NAV (7 decimals), for the conservative camp value. */
  loadLastNav(): Promise<bigint | null>;
  saveLastNav(nav: bigint): Promise<void>;
  /**
   * XLM an owner request was refused for (its fee, stroops), kept out of
   * the automatic conversion until an owner request lands; null for none.
   */
  loadFeeNeed(): Promise<bigint | null>;
  saveFeeNeed(fee: bigint | null): Promise<void>;
}

/**
 * An {@link EntryStore} that lives for one process (`npm run exit`). It
 * starts with no leaf counter, so the first owner signature uses the
 * restore gap from the on-chain mark, exactly as after a restore.
 */
export class MemoryEntryStore implements EntryStore {
  private counter: number | null = null;
  private pending: PendingState = { entry: null, expiredUnlanded: 0 };
  private hold: ExitHold | null = null;
  private nav: bigint | null = null;
  private feeNeed: bigint | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  reserveLeaf(choose: (local: number | null) => LeafChoice): Promise<LeafChoice> {
    const next = this.queue.then(() => {
      const choice = choose(this.counter);
      this.counter = choice.leaf;
      return choice;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
  loadPending(): Promise<PendingState> {
    return Promise.resolve(this.pending);
  }
  savePending(state: PendingState): Promise<void> {
    this.pending = state;
    return Promise.resolve();
  }
  loadHold(): Promise<ExitHold | null> {
    return Promise.resolve(this.hold);
  }
  saveHold(hold: ExitHold | null): Promise<void> {
    this.hold = hold;
    return Promise.resolve();
  }
  loadLastNav(): Promise<bigint | null> {
    return Promise.resolve(this.nav);
  }
  saveLastNav(nav: bigint): Promise<void> {
    this.nav = nav;
    return Promise.resolve();
  }
  loadFeeNeed(): Promise<bigint | null> {
    return Promise.resolve(this.feeNeed);
  }
  saveFeeNeed(fee: bigint | null): Promise<void> {
    this.feeNeed = fee;
    return Promise.resolve();
  }
}
