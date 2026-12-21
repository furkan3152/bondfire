/**
 * The memo of a send to an exchange (decision 28, I19). A memo is required
 * unless the user ticked `My exchange gives no memo` on purpose, or the
 * destination is a muxed M address that carries its own ID. Digits that fit
 * a uint64 become an ID memo; anything else is a text memo of at most 28
 * UTF-8 bytes. A memo that does not fit is refused, never truncated.
 */

/** Largest text memo, in UTF-8 bytes (Stellar protocol). */
export const TEXT_MEMO_MAX_BYTES = 28;
const UINT64_MAX = 2n ** 64n - 1n;

export type ExchangeMemo =
  { type: "none" } | { type: "id"; value: string } | { type: "text"; value: string };

export type MemoRefusal = "missing" | "tooLong" | "muxedHasId" | "required";

/** A refused memo. `message` is the one-line error of SPEC 5.2; nothing was sent. */
export class MemoError extends Error {
  constructor(
    readonly reason: MemoRefusal,
    readonly bytes = 0,
  ) {
    super(
      reason === "missing"
        ? "Memo missing. Nothing was sent."
        : reason === "tooLong"
          ? `Memo too long: ${String(bytes)} bytes, at most ${String(TEXT_MEMO_MAX_BYTES)}. Nothing was sent.`
          : reason === "required"
            ? "This exchange needs a memo (SEP-29). Nothing was sent."
            : "This address already carries its memo. Clear the memo field. Nothing was sent.",
    );
  }
}

/** The UTF-8 length of `text` in bytes. */
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Turns the memo field into the memo to send.
 * @param input the memo field as typed
 * @param noMemo the `My exchange gives no memo` box: when ticked, no memo is
 *   sent even if the field still holds text
 * @param muxed whether the destination is an M address
 */
export function parseExchangeMemo(input: string, noMemo: boolean, muxed: boolean): ExchangeMemo {
  // A ticked box sends no memo, whatever the (greyed-out) field still holds:
  // what is signed and shown is what is sent.
  if (noMemo) return { type: "none" };
  const memo = input.trim();
  if (muxed) {
    if (memo !== "") throw new MemoError("muxedHasId");
    return { type: "none" };
  }
  if (memo === "") throw new MemoError("missing");
  // "0" or digits without a leading zero that fit a uint64: an ID memo.
  // A leading zero is kept exactly by sending text.
  if (/^(0|[1-9]\d{0,19})$/.test(memo) && BigInt(memo) <= UINT64_MAX) {
    return { type: "id", value: memo };
  }
  const bytes = utf8Bytes(memo);
  if (bytes > TEXT_MEMO_MAX_BYTES) throw new MemoError("tooLong", bytes);
  return { type: "text", value: memo };
}

/**
 * SEP-29: an account requires a memo on incoming payments when its data
 * entry `config.memo_required` holds "1" (base64 `MQ==` in Horizon).
 */
export const MEMO_REQUIRED_KEY = "config.memo_required";

/** Whether a Horizon account's `data_attr` asks for a memo (SEP-29). */
export function memoRequiredFromData(data: Readonly<Record<string, string>> | undefined): boolean {
  return data?.[MEMO_REQUIRED_KEY] === "MQ==";
}

/**
 * Refuses a memo-less send to an account that requires a memo, even when
 * `My exchange gives no memo` was ticked (I19). An M address carries its own
 * ID and passes.
 */
export function checkMemoRequired(memo: ExchangeMemo, muxed: boolean, required: boolean): void {
  if (required && !muxed && memo.type === "none") throw new MemoError("required");
}
