/**
 * Every failure the app shows is one short sentence in its own words: what
 * did not happen, where the money is, what to do. Raw text (JSON, HTML,
 * transaction hashes, host errors) never reaches the screen; a contract
 * error code the README documents is kept as `#NNNN`.
 *
 * Loaded with the first paint: only `@bondfire/core/entry` (no Stellar SDK)
 * is imported. Errors defined next to the SDK (`RpcRefusedError`,
 * `SimulationError`) are recognised by their name or message.
 */
import {
  AlreadyLandedError,
  CampAddressError,
  FeeShortError,
  HorizonBehindError,
  LeafError,
  MemoError,
  NothingToSendError,
  PendingEntryError,
  PendingOtherCallError,
  PreflightError,
  StellarRefusal,
  TakeOutError,
  TransactionFailedError,
  TransactionTimeError,
  XlmPriceError,
} from "@bondfire/core/entry";

/** The words this module needs (ui/strings.ts `errors`). */
export interface ErrorWords {
  /** The take-out sheet of a camp with nothing in it, also right after a take-out. */
  campEmpty: string;
  cantReach: string;
  cantReachSent: string;
  /** The Stellar server named another camp address than the keys give. */
  wrongCamp: string;
  /** No second source for the XLM price, or it disagrees: nothing was converted. */
  xlmPrice: (reason: "unavailable" | "differs") => string;
  /** Horizon does not show the last confirmed transaction yet; the next step did not start. */
  horizonBehind: string;
  busy: string;
  notConfirmed: string;
  /** A transaction that reached the ledger and failed; `code` is its contract error, if any. */
  failedOnChain: (code: number | null) => string;
  poolMoved: string;
  priceMoved: string;
  clock: string;
  tooLate: string;
  landed: string;
  waiting: (when: string) => string;
  friendbotBusy: string;
  friendbotDown: string;
  noCampHere: string;
  otherWindow: string;
  noDestination: string;
  noTrust: string;
  lineFull: string;
  underfunded: string;
  /**
   * A token contract's "no balance" (`#10`, `#13`) where only the sender's
   * USDC can be meant (the gift page); elsewhere these read as `refusedCode`.
   */
  noUsdc?: string;
  refusedCode: (code: number) => string;
  refused: string;
  unknown: string;
}

/** A failure's message, whatever was thrown (the RPC client throws plain `{ code, message }` objects). */
export function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null && "message" in e && typeof e.message === "string") {
    return e.message;
  }
  return String(e);
}

const NETWORK =
  /failed to fetch|networkerror|network error|load failed|err_network|econn|timeout|timed out|socket hang up/i;

/** Whether the failure is the network (the request may or may not have reached Stellar). */
export function isNetworkFailure(e: unknown): boolean {
  for (let x: unknown = e, depth = 0; x !== undefined && x !== null && depth < 5; depth++) {
    if (NETWORK.test(messageOf(x))) return true;
    const status = (x as { response?: { status?: unknown } }).response?.status;
    if (typeof status === "number" && (status === 429 || status >= 500)) return true;
    x = x instanceof Error ? x.cause : undefined;
  }
  return false;
}

/** The first contract error code a failure names (`Error(Contract, #5305)`), if any. */
export function contractCode(e: unknown): number | null {
  if (e instanceof TransactionFailedError) return e.contractCodes[0] ?? null;
  const fromEvents = (e as { contractCode?: unknown }).contractCode;
  if (typeof fromEvents === "number") return fromEvents;
  const m = /Error\(Contract, #(\d+)\)/.exec(messageOf(e));
  return m?.[1] === undefined ? null : Number(m[1]);
}

/** Pool price checks the camp makes when a pass is signed (vault `InvalidPrice`). */
const PRICE_CODES = new Set([5305]);
/** A token contract's "no balance / no trustline" (`#13`) and "not enough" (`#10`). */
const NO_BALANCE_CODES = new Set([10, 13]);

/**
 * The sentence for a failure.
 * @param when turns a ledger into a short date, for a request that waits until a ledger
 */
export function errorText(e: unknown, w: ErrorWords, when?: (ledger: number) => string): string {
  const at = (ledger: number) => (when ? when(ledger) : `ledger ${String(ledger)}`);
  if (e instanceof TransactionTimeError) return e.clockOff ? w.clock : w.tooLate;
  if (e instanceof AlreadyLandedError) return w.landed;
  if (e instanceof CampAddressError) return w.wrongCamp;
  if (e instanceof HorizonBehindError) return w.horizonBehind;
  if (e instanceof XlmPriceError) return w.xlmPrice(e.reason);
  if (e instanceof PendingOtherCallError || e instanceof PendingEntryError) {
    return w.waiting(at(e.expiration));
  }
  // Messages these errors carry are already plain sentences that say what moved.
  if (
    e instanceof MemoError ||
    e instanceof NothingToSendError ||
    e instanceof TakeOutError ||
    e instanceof PreflightError ||
    e instanceof FeeShortError ||
    e instanceof LeafError
  ) {
    return firstLine(messageOf(e));
  }
  if (e instanceof StellarRefusal) return refusalText(e, w);
  if (e instanceof TransactionFailedError) {
    if (e.footprintMiss) return w.poolMoved;
    return w.failedOnChain(e.contractCodes[0] ?? null);
  }
  const text = messageOf(e);
  if (/friendbot failed/i.test(text))
    return /\b429\b/.test(text) ? w.friendbotBusy : w.friendbotDown;
  if (/no camp on this device/i.test(text)) return w.noCampHere;
  if (/ended (NOT_FOUND|PENDING)|TRY_AGAIN_LATER|not confirmed/i.test(text)) return w.notConfirmed;
  if (/txBadSeq|tx_bad_seq/i.test(text)) return w.otherWindow;
  const code = contractCode(e);
  if (code !== null) {
    if (PRICE_CODES.has(code)) return w.priceMoved;
    if (NO_BALANCE_CODES.has(code) && w.noUsdc !== undefined) return w.noUsdc;
    return w.refusedCode(code);
  }
  if ((e as { name?: unknown }).name === "RpcRefusedError") return w.busy;
  if (isNetworkFailure(e)) return w.cantReachSent;
  if (/^Account not found/i.test(text)) return w.noDestination;
  return plain(e) ?? w.unknown;
}

/**
 * Whether a failed send to an exchange is known not to have moved anything:
 * Stellar answered with a refusal, or the library stopped before sending.
 * Any other failure (no reply, a timeout, a 5xx) may still have landed.
 */
export function sendNotLanded(e: unknown): boolean {
  if (
    e instanceof StellarRefusal ||
    e instanceof TransactionTimeError ||
    e instanceof MemoError ||
    e instanceof NothingToSendError ||
    e instanceof PreflightError ||
    e instanceof XlmPriceError ||
    // Thrown only while the send is being built, never after it was sent.
    e instanceof HorizonBehindError
  ) {
    return true;
  }
  if (isNetworkFailure(e)) return false;
  // `ExchangeCheckError` (chain/camp.ts) and the library's checks before a send end so.
  return e instanceof Error && STOPPED_BEFORE.test(e.message.trim());
}

/** A refused classic transaction, by its operation codes. */
function refusalText(e: StellarRefusal, w: ErrorWords): string {
  const ops = e.codes.operations ?? [];
  if (ops.includes("op_no_destination")) return w.noDestination;
  if (ops.includes("op_no_trust") || ops.includes("op_not_authorized")) return w.noTrust;
  if (ops.includes("op_line_full")) return w.lineFull;
  if (ops.includes("op_underfunded") || e.codes.transaction === "tx_insufficient_balance") {
    return w.underfunded;
  }
  if (e.codes.transaction === "tx_bad_seq") return w.otherWindow;
  if (e.codes.transaction === "tx_insufficient_fee") return w.busy;
  return w.refused;
}

const firstLine = (s: string) => s.split("\n")[0] ?? s;

/** The library's checks that stop before anything is signed or sent end with this. */
const STOPPED_BEFORE = /Nothing was (signed or sent|sent|signed|sold|moved)\.$/;
/** Other sentences of the library that are written for the owner. */
const OWNER_SENTENCES = [/^The entry wallet has not received XLM yet\.$/];

/**
 * A message the library wrote for the owner (it says what did not happen),
 * or null for anything else: a JavaScript error, an HTTP client's status
 * line, a server's reply, JSON, HTML, a hash or a host error.
 */
function plain(e: unknown): string | null {
  if (!(e instanceof Error) || e.name !== "Error") return null;
  const line = firstLine(e.message).trim();
  if (line.length > 160 || /[{}<>]|HostError|\b[0-9a-f]{40,}\b|\b[GCM][A-Z2-7]{55}\b/.test(line)) {
    return null;
  }
  if (STOPPED_BEFORE.test(line) || OWNER_SENTENCES.some((r) => r.test(line))) return line;
  return null;
}

/** Why the `Take out` sheet has no plan; `final` when asking again now would not help. */
export interface QuoteFailure {
  text: string;
  final: boolean;
}

/**
 * A refusal (the issuer froze the money, or there is none) is told as such;
 * anything else means the camp could not be read, and the sheet offers Retry.
 */
export function quoteFailure(e: unknown, w: ErrorWords): QuoteFailure {
  if (e instanceof TakeOutError && e.reason === "nothing")
    return { text: w.campEmpty, final: true };
  return e instanceof TakeOutError
    ? { text: errorText(e, w), final: true }
    : { text: w.cantReach, final: false };
}
