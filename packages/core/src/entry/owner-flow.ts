/**
 * One owner (rule 0) transaction from the entry wallet, in the order of
 * SPEC 3.5 and 3.8:
 *
 * 1. A pending signed entry that did not land is resubmitted unchanged
 *    until its expiration ledger, before any new leaf is used.
 * 2. Recording simulation of the new call; a rejection spends no leaf.
 * 3. Pre-flight (fee, reserve, trustlines); a refusal spends no leaf.
 * 4. The on-chain mark is read, the leaf chosen within the jump bound and
 *    the counter persisted, all before the signature is made.
 * 5. The signed entry is recorded as pending, then submitted; it is cleared
 *    when it lands.
 *
 * The chain and the key worker are reached only through {@link OwnerPorts},
 * so the order is the same in the browser and in scripts.
 */
import {
  LeafError,
  chooseOwnerLeaf,
  pendingAction,
  sameCall,
  type LeafChoice,
  type PendingEntry,
} from "./leaf.ts";
import type { PreflightError } from "./preflight.ts";
import type { EntryStore } from "./store.ts";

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

/** Clears or resubmits the pending entry. Returns its result when it was `call` itself. */
async function settlePending<R, Result>(
  ports: OwnerPorts<R, Result>,
  store: EntryStore,
  call: EncodedCall,
): Promise<{ done: OwnerCallResult<Result> | null; expiredUnlanded: number }> {
  const state = await store.loadPending();
  const pending = state.entry;
  if (pending === null) return { done: null, expiredUnlanded: state.expiredUnlanded };
  const action = pendingAction(pending, await ports.latestLedger(), await ports.mark());
  if (action === "landed") {
    await store.savePending({ entry: null, expiredUnlanded: 0 });
    return { done: null, expiredUnlanded: 0 };
  }
  if (action === "expired") {
    const expiredUnlanded = state.expiredUnlanded + 1;
    await store.savePending({ entry: null, expiredUnlanded });
    return { done: null, expiredUnlanded };
  }
  let result: Result;
  try {
    result = await ports.submit(pending.call, pending.auth);
  } catch (error) {
    throw new PendingEntryError(pending.expiration, { cause: error });
  }
  await store.savePending({ entry: null, expiredUnlanded: 0 });
  if (sameCall(pending.call, call)) {
    return { done: { result, resubmitted: true, leaf: pending.leaf }, expiredUnlanded: 0 };
  }
  return { done: null, expiredUnlanded: 0 };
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
    chooseOwnerLeaf(local, mark, () => ports.random(), settled.expiredUnlanded),
  );
  if (choice.reuse && !(await ports.confirmReuse())) {
    throw new LeafError("jump", mark, choice.leaf);
  }

  const signed = await ports.sign(recorded, choice.leaf);
  await store.savePending({
    entry: { leaf: choice.leaf, expiration: signed.expiration, auth: signed.auth, call },
    expiredUnlanded: settled.expiredUnlanded,
  });
  if (onSigned) await onSigned();
  const result = await ports.submit(call, signed.auth);
  await store.savePending({ entry: null, expiredUnlanded: 0 });
  return { result, resubmitted: false, leaf: choice.leaf };
}
