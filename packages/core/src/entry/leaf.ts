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
 *   inside it.
 * - A signed entry that did not land is resubmitted unchanged until its
 *   expiration ledger before the next leaf is used.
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
 */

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
  if (mark >= LMS_BAND_START) return mark + 1;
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
