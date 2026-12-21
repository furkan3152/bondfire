/**
 * One owner (rule 0) transaction from the entry wallet, in the order of
 * SPEC 3.5 and 3.8:
 *
 * 1. A pending signed entry that did not land is resubmitted unchanged
 *    until its expiration ledger, before any new leaf is used, but only
 *    when the new request is the same intent ({@link sameIntent}); any
 *    other request is refused with {@link PendingOtherCallError} until the
 *    pending entry has landed or expired, so nothing is sent that the sheet
 *    on screen does not show.
 * 2. Recording simulation of the new call; a rejection spends no leaf.
 * 3. Pre-flight (fee, reserve, trustlines); a refusal spends no leaf.
 * 4. The on-chain mark is read, the leaf chosen within the jump bound and
 *    the counter persisted, all before the signature is made.
 * 5. The signed entry is recorded as pending, then submitted; it is cleared
 *    when it lands. A submission that landed and failed only because the
 *    footprint went stale is submitted again with the same signed entries,
 *    after the next ledger (see {@link submitSigned}).
 *
 * The chain and the key worker are reached only through {@link OwnerPorts},
 * so the order is the same in the browser and in scripts.
 */
import {
  LeafError,
  chooseOwnerLeaf,
  pendingAction,
  sameIntent,
  type LeafChoice,
  type PendingEntry,
} from "./leaf.ts";
import { TransactionFailedError } from "./failure.ts";
import type { PreflightError } from "./preflight.ts";
import type { EntryStore, PendingState } from "./store.ts";

/** A contract call with its arguments as base64 XDR. */
export type EncodedCall = PendingEntry["call"];

export interface OwnerPorts<Recorded, Result> {
  /** Recording-mode simulation; throws when the contracts reject the call. */
  record(call: EncodedCall): Promise<{ fee: bigint; recorded: Recorded }>;
  /** The pre-flight of SPEC 3.5 step 4 for a transaction with this fee. */
  preflight(fee: bigint): Promise<PreflightError | null>;
  /** The camp's on-chain `lms_next_leaf`. */
  mark(): Promise<number>;
  latestLedger(): Promise<number>;
  /** Signs the camp's entries at `leaf`; returns them as base64 XDR with their expiration. */
  sign(recorded: Recorded, leaf: number): Promise<{ auth: string[]; expiration: number }>;
  /** Enforce-mode simulation with the signed entries, envelope signature, submit and wait. */
  submit(call: EncodedCall, auth: string[]): Promise<Result>;
  /** Restore-gap random integer in `0..11`. */
  random(): number;
  /** Asked before the band's last-resort leaf reuse; false refuses. */
  confirmReuse(): Promise<boolean>;
  /** Waits before a footprint-miss retry (the next ledger); none when absent. */
  pause?(): Promise<void>;
  /** Hears a pending entry that expired without landing, after it was cleared. */
  onExpired?(entry: PendingEntry): Promise<void>;
}

export interface OwnerCallResult<Result> {
  result: Result;
  /** True when an earlier, identical signed entry was resubmitted instead of signing anew. */
  resubmitted: boolean;
  leaf: number;
}

/** An earlier signed entry is still valid and did not land. Nothing new was signed. */
export class PendingEntryError extends Error {
  constructor(
    readonly expiration: number,
    options?: ErrorOptions,
  ) {
    super(
      `An earlier signature is still waiting (until ledger ${String(expiration)}). Nothing new was signed.`,
      options,
    );
  }
}

/**
 * A different owner request is still pending: its signed entry may land
 * until `expiration`. The new request was refused and nothing was signed or
 * sent; the pending one is not sent either. It can be completed by asking
 * for the same request again, or left to expire.
 */
export class PendingOtherCallError extends Error {
  constructor(
    readonly pending: PendingEntry["call"],
    readonly expiration: number,
  ) {
    super(
      `An earlier signed request (${pending.method}) is still waiting until ledger ${String(expiration)}. Nothing new was signed or sent.`,
    );
  }
}

/**
 * The same request was already signed and the camp's key mark has moved
 * past its leaf, so it landed. Nothing new was signed or sent.
 */
export class AlreadyLandedError extends Error {
  constructor(readonly leaf: number) {
    super("This request was signed earlier and has landed. Nothing new was signed.");
  }
}

/** The call's authorization does not fit one owner signature. Nothing was signed. */
export class OwnerAuthError extends Error {
  constructor(
    readonly reason: "foreign" | "several",
    address: string,
  ) {
    super(
      reason === "foreign"
        ? `The call needs a signature from ${address}. Nothing was signed.`
        : "The call needs more than one camp signature. Nothing was signed.",
    );
  }
}

/**
 * Checked on the recording simulation, before a leaf is reserved: the call
 * needs at most one signature, from the camp. One LMS leaf never signs two
 * digests (a one-time key reused).
 * @param addresses the address of each recorded auth entry; null for source-account entries
 */
export function checkOwnerAuth(addresses: readonly (string | null)[], camp: string): void {
  let campEntries = 0;
  for (const a of addresses) {
    if (a === null) continue;
    if (a !== camp) throw new OwnerAuthError("foreign", a);
    campEntries++;
  }
  if (campEntries > 1) throw new OwnerAuthError("several", camp);
}

/**
 * Submits signed entries; again, up to {@link OWNER_FOOTPRINT_TRIES} sends,
 * after each {@link TransactionFailedError} with `footprintMiss` (the host's
 * `Error(Storage, ExceededLimit)` "outside of the footprint" event,
 * `isFootprintMiss` in chain.ts), with `ports.pause` (the next ledger)
 * before each retry; after no other failure. `onPublished` runs after every `TransactionFailedError`,
 * before the retry or the rethrow: the signature is then on the ledger.
 *
 * Why this cannot spend a second leaf or sign a second message: the retry
 * passes the same `auth` strings, so nothing is signed and no leaf is
 * reserved. `submit` re-simulates in enforce mode with those entries, which
 * yields a footprint for the current state, rebuilds the envelope on the
 * fee payer's next sequence number and signs only that envelope. The leaf's
 * signature covers the entry's nonce, expiration ledger and invocation, not
 * the footprint, so it is unchanged and still valid. The failed transaction
 * rolled back all its contract effects, nonce and `lms_next_leaf` included,
 * so the entry has not been used. If it somehow had, the host would refuse
 * the nonce: one signed entry runs at most once. If the entry has expired,
 * the enforce simulation refuses it and nothing is sent.
 *
 * Limits:
 * - The pre-flight covered the fee of one transaction; each retry spends
 *   another fee from the fee payer (the entry account in the web app).
 * - A second failure leaves the entry pending; the next owner call
 *   resubmits it before any new leaf (and that resubmission may retry once).
 * - The retry depends on the RPC returning diagnostic events with the
 *   final `getTransaction` status. An RPC that omits them gives
 *   `footprintMiss: false`, and the failure is not retried.
 * - The failed transaction published the LMS signature. If the entry then
 *   expires without landing, {@link PendingEntry.published} keeps the band's
 *   last-resort reuse (SPEC 3.8) from reusing that leaf.
 *
 * Covers the entry wallet's owner calls ({@link runOwnerCall}). The script
 * pipeline (`submitCampCall` in camp.ts: `grant-local`, `npm run demo`) has
 * its own retry with the same rule (`sendCampCall`).
 */
export async function submitSigned<R, Result>(
  ports: OwnerPorts<R, Result>,
  call: EncodedCall,
  auth: string[],
  onPublished: () => Promise<void> = () => Promise.resolve(),
): Promise<Result> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ports.submit(call, auth);
    } catch (error) {
      if (!(error instanceof TransactionFailedError)) throw error;
      await onPublished();
      if (!error.footprintMiss || attempt >= OWNER_FOOTPRINT_TRIES) throw error;
    }
    if (ports.pause) await ports.pause();
  }
}

/** Sends of one signed owner entry while each fails with a footprint miss. */
export const OWNER_FOOTPRINT_TRIES = 3;

/** {@link submitSigned} for the stored pending entry; marks it `published` on a failed transaction. */
function submitPending<R, Result>(
  ports: OwnerPorts<R, Result>,
  store: EntryStore,
  state: PendingState & { entry: PendingEntry },
): Promise<Result> {
  const { entry } = state;
  return submitSigned(ports, entry.call, entry.auth, async () => {
    if (entry.published === true) return;
    await store.savePending({ ...state, entry: { ...entry, published: true } });
  });
}

/**
 * The stored pending entry after settling what the chain already decided: a
 * landed entry is cleared; an expired one is cleared, counted, its leaf kept
 * out of reuse when its signature is public, and `onExpired` hears it.
 * Returns the entry while it may still land, else null.
 */
export async function settledPending(
  store: EntryStore,
  latestLedger: () => Promise<number>,
  mark: () => Promise<number>,
  onExpired?: (entry: PendingEntry) => Promise<void>,
): Promise<{ state: PendingState; landed: PendingEntry | null }> {
  const state = await store.loadPending();
  const pending = state.entry;
  if (pending === null) return { state, landed: null };
  const action = pendingAction(pending, await latestLedger(), await mark());
  if (action === "landed") {
    const cleared = { entry: null, expiredUnlanded: 0 };
    await store.savePending(cleared);
    return { state: cleared, landed: pending };
  }
  if (action === "expired") {
    const cleared = {
      entry: null,
      expiredUnlanded: state.expiredUnlanded + 1,
      publishedLeaf: pending.published === true ? pending.leaf : (state.publishedLeaf ?? null),
    };
    await store.savePending(cleared);
    if (onExpired) await onExpired(pending);
    return { state: cleared, landed: null };
  }
  return { state, landed: null };
}

/**
 * Settles the pending entry before `call`: resubmits it when `call` is the
 * same intent (and returns its result as `call`'s), refuses `call` while a
 * different request may still land, and refuses a request whose earlier
 * signature already landed.
 */
async function settlePending<R, Result>(
  ports: OwnerPorts<R, Result>,
  store: EntryStore,
  call: EncodedCall,
): Promise<{
  done: OwnerCallResult<Result> | null;
  expiredUnlanded: number;
  publishedLeaf: number | null;
}> {
  const { state, landed } = await settledPending(
    store,
    () => ports.latestLedger(),
    () => ports.mark(),
    ports.onExpired?.bind(ports),
  );
  if (landed !== null && sameIntent(landed.call, call)) throw new AlreadyLandedError(landed.leaf);
  const pending = state.entry;
  const publishedLeaf = state.publishedLeaf ?? null;
  if (pending === null)
    return { done: null, expiredUnlanded: state.expiredUnlanded, publishedLeaf };
  if (!sameIntent(pending.call, call))
    throw new PendingOtherCallError(pending.call, pending.expiration);
  let result: Result;
  try {
    result = await submitPending(ports, store, { ...state, entry: pending });
  } catch (error) {
    throw new PendingEntryError(pending.expiration, { cause: error });
  }
  await store.savePending({ entry: null, expiredUnlanded: 0 });
  return {
    done: { result, resubmitted: true, leaf: pending.leaf },
    expiredUnlanded: 0,
    publishedLeaf: null,
  };
}

/**
 * Sends the pending signed entry again with its own call (`Finish the
 * earlier request`), the same way {@link runOwnerCall} does for the same
 * intent; nothing new is signed. Null when no entry is pending or it has
 * expired; {@link AlreadyLandedError} when it has landed.
 */
export async function finishPending<R, Result>(
  ports: OwnerPorts<R, Result>,
  store: EntryStore,
): Promise<OwnerCallResult<Result> | null> {
  const call = (await store.loadPending()).entry?.call;
  if (call === undefined) return null;
  return (await settlePending(ports, store, call)).done;
}

/**
 * Runs one owner call. `onSigned` runs after the signature and before the
 * submit (the take-out sets the exit hold there).
 */
export async function runOwnerCall<R, Result>(
  ports: OwnerPorts<R, Result>,
  store: EntryStore,
  call: EncodedCall,
  onSigned?: () => Promise<void>,
): Promise<OwnerCallResult<Result>> {
  const settled = await settlePending(ports, store, call);
  if (settled.done !== null) return settled.done;

  const { fee, recorded } = await ports.record(call);
  const refusal = await ports.preflight(fee);
  if (refusal !== null) throw refusal;

  const mark = await ports.mark();
  const choice: LeafChoice = await store.reserveLeaf((local) =>
    chooseOwnerLeaf(
      local,
      mark,
      () => ports.random(),
      settled.expiredUnlanded,
      settled.publishedLeaf,
    ),
  );
  if (choice.reuse && !(await ports.confirmReuse())) {
    throw new LeafError("jump", mark, choice.leaf);
  }

  const signed = await ports.sign(recorded, choice.leaf);
  const pending = {
    entry: { leaf: choice.leaf, expiration: signed.expiration, auth: signed.auth, call },
    expiredUnlanded: settled.expiredUnlanded,
    publishedLeaf: settled.publishedLeaf,
  };
  await store.savePending(pending);
  if (onSigned) await onSigned();
  const result = await submitPending(ports, store, pending);
  await store.savePending({ entry: null, expiredUnlanded: 0 });
  return { result, resubmitted: false, leaf: choice.leaf };
}
