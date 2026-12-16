/**
 * One money operation of the entry wallet at a time. A sweep, a take-out,
 * a sale and a send all spend from the same account and read the exit
 * hold; run one after another, a sweep always sees the hold that a
 * take-out set, and no two of them share a sequence number.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  /** Runs `task` after every task queued before it has settled. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
