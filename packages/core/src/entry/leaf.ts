/**
 * The LMS leaf rule of the owner app (SPEC 3.8, I11, I20, threat row 9),
 * as pure functions over the on-chain mark (`lms_next_leaf`), the local
 * counter (the highest leaf handed to a signature, persisted before the
 * signature leaves the key worker) and the pending signed entry.
 *
 * - `leaf = max(local + 1, mark)`, and never past the vault's jump bound:
 *   `min(mark + 16, 991)` below the band, `mark + 1` inside it (from 992).
 * - After a restore (no local counter) the first leaf is
 *   `min(mark + 4 + random(0..11), 991)` below the band and `mark + 1`
 *   inside it, at most the key's last leaf.
 * - A signed entry that did not land is resubmitted unchanged until its
 *   expiration ledger, when the next request is the same intent
 *   ({@link sameIntent}); a different request waits until it has expired.
 * - Last resort, inside the band only: after two consecutive signatures that
 *   never landed and whose entries expired, the newest leaf may be reused
 *   after a warning (ML-DSA is still required). A signature whose
 *   transaction reached the ledger and failed is public, so it is not one
 *   that "never landed" for this rule: its leaf is never reused
 *   (`publishedLeaf`). No shipped caller confirms this reuse: `EntryWallet`
 *   refuses it unless given a `confirmReuse`, and neither the web app nor
 *   `scripts/exit.ts` passes one, so there the case ends in a "jump" refusal.
 *
 * The vault's on-chain mark records only signatures that landed; a leaf whose
 * signature is public in a failed transaction is kept out of use here, by
 * `publishedLeaf`, not by the chain.
 *
 * What the restore gap does and does not guarantee:
 * - It keeps a restored device off the leaves just above the mark, which an
 *   earlier device may have signed without landing. It does not make reuse
 *   impossible: two restores at the same mark whose first signatures never
 *   land pick the same leaf with probability 1 in 12 per pair (`npm run
 *   exit` is a restore on every run, since its store lives for one process).
 * - Two devices that use one key file at the same time both take
 *   `max(local + 1, mark)` and sign the same leaf; nothing here prevents
 *   that, and re-reading the mark just before signing would not either.
 * - A leaf signed twice is public only if both signatures reach the network
 *   (sent, or landed and failed); one that never left a device is not.
 * - In every case each owner action also needs the ML-DSA-65 signature: a
 *   weakened LMS leaf alone authorizes nothing.
 * - The same leaf and message always give the same LMS bytes (see
 *   `LmsKey.sign`), so signing one message again (the camp's leaf-0 proof
 *   of possession after a reload) adds nothing. An owner call signed anew
 *   has a new nonce, so a new message: that is a second message on the leaf.
 */

import { samePassEnd } from "./time.ts";

/** Leaves of the owner LMS key (H = 10). */
export const LMS_LEAVES = 1024;
/** First leaf of the reserved band (vault `LMS_BAND_START`). */
export const LMS_BAND_START = 992;
/** Largest move of the mark per signature below the band (vault `LMS_MAX_JUMP`). */
export const LMS_MAX_JUMP = 16;
/** The restore gap: `4 + random(0..RESTORE_GAP_SPREAD - 1)`. */
export const RESTORE_GAP_BASE = 4;
export const RESTORE_GAP_SPREAD = 12;
/** From this leaf the shield shows cracks and Take out warns (SPEC 3.8). */
export const LMS_LOW_LEAF_WARNING = 900;

/** The highest leaf the vault accepts for the mark `mark` (vault `check_lms_leaf`). */
export function leafJumpBound(mark: number): number {
  return mark < LMS_BAND_START ? Math.min(mark + LMS_MAX_JUMP, LMS_BAND_START - 1) : mark + 1;
}

export type LeafRefusal = "jump" | "exhausted" | "stale";

/** No leaf can be used without breaking a rule. Nothing was signed. */
export class LeafError extends Error {
  constructor(
    readonly reason: LeafRefusal,
    readonly mark: number,
    readonly wanted: number,
  ) {
    super(
      reason === "exhausted"
        ? "This camp's key has no signatures left. Nothing was signed."
        : reason === "stale"
          ? "The camp's key state is behind the chain. Nothing was signed."
          : `Too many signatures did not land (leaf ${String(wanted)}, chain at ${String(mark)}). Nothing was signed.`,
    );
  }
}

/** The first leaf after a restore. `random` returns an integer in `0..RESTORE_GAP_SPREAD-1`. */
export function restoreLeaf(mark: number, random: () => number): number {
  if (mark >= LMS_BAND_START) return Math.min(mark + 1, LMS_LEAVES - 1);
  const r = random();
  if (!Number.isInteger(r) || r < 0 || r >= RESTORE_GAP_SPREAD) {
    throw new Error(`restore gap random out of range: ${String(r)}`);
  }
  return Math.min(mark + RESTORE_GAP_BASE + r, LMS_BAND_START - 1);
}

export interface LeafChoice {
  leaf: number;
  /** True only for the band's last-resort reuse; the UI warns first. */
  reuse: boolean;
}

/**
 * The leaf for the next owner signature.
 * @param local the persisted counter, or null after a restore
 * @param mark the on-chain `lms_next_leaf`, read immediately before
 * @param random restore-gap source (see {@link restoreLeaf})
 * @param expiredUnlanded consecutive signatures that never landed and expired
 * @param publishedLeaf the newest leaf whose signature is on the ledger in a
 *   failed transaction ({@link PendingEntry.published}); never reused
 */
export function chooseOwnerLeaf(
  local: number | null,
  mark: number,
  random: () => number,
  expiredUnlanded = 0,
  publishedLeaf: number | null = null,
): LeafChoice {
  if (!Number.isInteger(mark) || mark < 0) throw new LeafError("stale", mark, mark);
  const bound = Math.min(leafJumpBound(mark), LMS_LEAVES - 1);
  if (mark > bound || mark >= LMS_LEAVES) throw new LeafError("exhausted", mark, mark);
  const leaf = local === null ? restoreLeaf(mark, random) : Math.max(local + 1, mark);
  if (leaf <= bound) return { leaf, reuse: false };
  // Last resort, band only: reuse the newest leaf after two expired, unlanded signatures.
  if (
    local !== null &&
    mark >= LMS_BAND_START &&
    expiredUnlanded >= 2 &&
    local >= mark &&
    local <= bound &&
    local !== publishedLeaf
  ) {
    return { leaf: local, reuse: true };
  }
  throw new LeafError(leaf >= LMS_LEAVES ? "exhausted" : "jump", mark, leaf);
}

/** A signed owner entry that was submitted but not yet seen to land. */
export interface PendingEntry {
  leaf: number;
  /** `signatureExpirationLedger` of the signed entry. */
  expiration: number;
  /** The signed authorization entries, base64 XDR, in order. */
  auth: string[];
  /** The call they authorize. */
  call: { contract: string; method: string; args: string[] };
  /**
   * True once a transaction carrying these entries reached the ledger and
   * failed: the LMS signature is then public, and the leaf is never reused.
   */
  published?: boolean;
}

export type PendingAction = "landed" | "resubmit" | "expired";

/** What to do with a pending entry before any new leaf is used. */
export function pendingAction(p: PendingEntry, latestLedger: number, mark: number): PendingAction {
  if (mark > p.leaf) return "landed";
  if (latestLedger <= p.expiration) return "resubmit";
  return "expired";
}

/** Whether two calls are the same request (same contract, method and XDR arguments). */
export function sameCall(a: PendingEntry["call"], b: PendingEntry["call"]): boolean {
  return (
    a.contract === b.contract &&
    a.method === b.method &&
    a.args.length === b.args.length &&
    a.args.every((x, i) => x === b.args[i])
  );
}

/**
 * Methods whose last argument is the pass's `valid_until` ledger: a retry of
 * the same pass computes it again from a later ledger, so it may differ by
 * minutes ({@link samePassEnd}); another end date is another request.
 */
const VALIDITY_LAST: readonly string[] = ["grant_keeper", "update_keeper"];

/** The ledger in a base64 XDR `ScVal` of type u32 (tag 3), or null for any other value. */
function u32Of(arg: string | undefined): number | null {
  if (arg === undefined || !/^AAAAA[A-Za-z0-9+/]{6}=$/.test(arg)) return null;
  const b = Uint8Array.from(atob(arg), (c) => c.charCodeAt(0));
  const view = new DataView(b.buffer);
  return b.length === 8 && view.getUint32(0) === 3 ? view.getUint32(4) : null;
}

/**
 * Whether two calls are the same request: same contract, method and XDR
 * arguments. Only a pass's `valid_until` may differ, by the minutes between
 * two tries; a pass with another end date is another request.
 */
export function sameIntent(a: PendingEntry["call"], b: PendingEntry["call"]): boolean {
  if (a.contract !== b.contract || a.method !== b.method || a.args.length !== b.args.length) {
    return false;
  }
  if (sameCall(a, b)) return true;
  if (!VALIDITY_LAST.includes(a.method)) return false;
  const [endA, endB] = [u32Of(a.args.at(-1)), u32Of(b.args.at(-1))];
  if (endA === null || endB === null || !samePassEnd(endA, endB)) return false;
  return a.args.slice(0, -1).every((x, i) => x === b.args[i]);
}
