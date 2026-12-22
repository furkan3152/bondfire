/**
 * The options of `npm run exit` (SPEC 4.5, I19) as a pure parser, so every
 * refusal is decided before the camp words are read or anything is signed.
 *
 *   npm run exit -- [--network testnet|mainnet] [--words-file <path>]
 *                   [--to <G|M> (--memo <memo> | --no-memo)] [--as-usdc]
 *                   [--entry-only] [--fee-source <G> [--fee-source-key-file <path>]]
 *                   [--direct-soroban-transfer <G>] [--rpc <url>] [--horizon <url>]
 *                   [--dry-run] [--record <path>]
 *   npm run exit -- --write-entry-key <new file> [--network ...] [--words-file <path>]
 *
 * - The 24 words are read from `--words-file` or from standard input, never
 *   from the command line (a shell history keeps argv).
 * - The network is the recovery file's own when `--network` is absent, and
 *   testnet when neither names one ({@link exitNetwork}).
 * - By default every camp balance (USTRY, USDC, native XLM) goes to the
 *   user's own entry account under rule 0, paid by the entry account.
 * - `--to` continues as the classic send of decision 28: a memo is required
 *   unless `--no-memo` is passed on purpose, an M address carries its own
 *   ID, and an account that sets SEP-29 `config.memo_required` refuses a
 *   memo-less send. `As XLM` is the default; `--as-usdc` sends USDC.
 * - `--entry-only` does only that send, for money already in the entry wallet.
 * - `--fee-source` pays the camp transfers from another account, whose
 *   secret key is read at run time (file or standard input).
 * - `--write-entry-key` only writes the entry wallet's secret key to a new
 *   file (mode 0600), so the raw `stellar` CLI can sign classic
 *   entry-wallet transactions (docs/EXIT.md). It moves nothing.
 * - `--direct-soroban-transfer` moves the camp balances in kind to another G
 *   address (for example when the entry key is compromised). A Soroban
 *   transfer carries no memo, so it is refused for an account that sets
 *   `config.memo_required`, and M addresses are refused.
 * - `--record` reads another testnet deployment record than
 *   `config/testnet.json` (a rehearsal deployment, docs/MAINNET.md). It is
 *   refused on mainnet, where only the committed record names the contracts.
 */
import type { EntryNetwork } from "./funding.ts";
import { parseExchangeMemo, type ExchangeMemo } from "./memo.ts";

export interface ExitOptions {
  /** `--network`, or null when it was not given ({@link exitNetwork}). */
  network: EntryNetwork | null;
  /** Path of a file holding the 24 words; null reads them from standard input. */
  wordsFile: string | null;
  /** Exchange address (G or M) for the send that follows the take-out. */
  to: string | null;
  /** The memo of that send, already checked (none only with `--no-memo` or an M address). */
  memo: ExchangeMemo | null;
  asUsdc: boolean;
  entryOnly: boolean;
  feeSource: string | null;
  /** Path of a file holding the fee source's secret key; null reads standard input. */
  feeSourceKeyFile: string | null;
  /** A G address that receives the camp balances directly, with no memo. */
  direct: string | null;
  rpcUrl: string | null;
  horizonUrl: string | null;
  /** Print the plan and stop before any signature. */
  dryRun: boolean;
  /** Only write the entry key to this new file; nothing moves. */
  writeEntryKey: string | null;
  /** Testnet only: a deployment record to use instead of `config/testnet.json`. */
  record: string | null;
}

/** A refused command line. Nothing was read or signed. */
export class ExitUsageError extends Error {}

const G_ADDRESS = /^G[A-Z2-7]{55}$/;
const M_ADDRESS = /^M[A-Z2-7]{68}$/;

const VALUE_FLAGS = new Set([
  "--network",
  "--words-file",
  "--to",
  "--memo",
  "--fee-source",
  "--fee-source-key-file",
  "--direct-soroban-transfer",
  "--rpc",
  "--horizon",
  "--write-entry-key",
  "--record",
]);
const SWITCHES = new Set(["--no-memo", "--as-usdc", "--entry-only", "--dry-run"]);

/** Parses the arguments after `npm run exit --`. Throws {@link ExitUsageError} or `MemoError`. */
export function parseExitArgs(argv: readonly string[]): ExitOptions {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (VALUE_FLAGS.has(name)) {
      const value = eq > 0 && name !== arg ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || (value.startsWith("--") && name !== "--memo")) {
        throw new ExitUsageError(`${name} needs a value.`);
      }
      if (values.has(name)) throw new ExitUsageError(`${name} is given twice.`);
      values.set(name, value);
    } else if (SWITCHES.has(arg)) {
      switches.add(arg);
    } else if (arg.startsWith("-")) {
      throw new ExitUsageError(`Unknown option ${arg}.`);
    } else {
      throw new ExitUsageError(
        "The camp words are never read from the command line. Use --words-file <path> or standard input.",
      );
    }
  }

  const network = values.get("--network") ?? null;
  if (network !== null && network !== "testnet" && network !== "mainnet") {
    throw new ExitUsageError("--network is testnet or mainnet.");
  }
  const record = values.get("--record") ?? null;
  if (record !== null) checkRecordNetwork(network);
  const to = values.get("--to")?.trim() ?? null;
  const memoText = values.get("--memo");
  const noMemo = switches.has("--no-memo");
  const entryOnly = switches.has("--entry-only");
  const asUsdc = switches.has("--as-usdc");
  const direct = values.get("--direct-soroban-transfer")?.trim() ?? null;
  const feeSource = values.get("--fee-source")?.trim() ?? null;
  const feeSourceKeyFile = values.get("--fee-source-key-file") ?? null;

  if (memoText !== undefined && noMemo) {
    throw new ExitUsageError("--memo and --no-memo cannot be used together.");
  }
  if (to === null && (memoText !== undefined || noMemo || asUsdc)) {
    throw new ExitUsageError("--memo, --no-memo and --as-usdc need --to <exchange address>.");
  }
  if (entryOnly && to === null) {
    throw new ExitUsageError("--entry-only sends to an exchange: it needs --to <address>.");
  }
  if (direct !== null && (to !== null || entryOnly)) {
    throw new ExitUsageError(
      "--direct-soroban-transfer cannot be combined with --to or --entry-only.",
    );
  }
  if (direct !== null && M_ADDRESS.test(direct)) {
    throw new ExitUsageError(
      "--direct-soroban-transfer refuses M addresses: a Soroban transfer carries no memo, so an exchange deposit sent this way is not credited.",
    );
  }
  if (direct !== null && !G_ADDRESS.test(direct)) {
    throw new ExitUsageError("--direct-soroban-transfer needs a G address.");
  }
  if (feeSource !== null && !G_ADDRESS.test(feeSource)) {
    throw new ExitUsageError("--fee-source needs a G address.");
  }
  if (feeSourceKeyFile !== null && feeSource === null) {
    throw new ExitUsageError("--fee-source-key-file needs --fee-source.");
  }
  if (feeSource !== null && entryOnly) {
    throw new ExitUsageError(
      "--fee-source pays for camp transfers; --entry-only makes none (the entry wallet pays its own send).",
    );
  }

  const writeEntryKey = values.get("--write-entry-key") ?? null;
  const allowedWithKeyFile = new Set(["--write-entry-key", "--network", "--words-file"]);
  if (
    writeEntryKey !== null &&
    ([...values.keys()].some((k) => !allowedWithKeyFile.has(k)) || switches.size > 0)
  ) {
    throw new ExitUsageError(
      "--write-entry-key only writes the key: use it with --network and --words-file alone.",
    );
  }

  let memo: ExchangeMemo | null = null;
  if (to !== null) {
    const muxed = M_ADDRESS.test(to);
    if (!muxed && !G_ADDRESS.test(to)) {
      throw new ExitUsageError("--to needs an exchange address (G… or M…). Nothing was sent.");
    }
    memo = parseExchangeMemo(memoText ?? "", noMemo, muxed);
  }

  return {
    network,
    wordsFile: values.get("--words-file") ?? null,
    to,
    memo,
    asUsdc,
    entryOnly,
    feeSource,
    feeSourceKeyFile,
    direct,
    rpcUrl: values.get("--rpc") ?? null,
    horizonUrl: values.get("--horizon") ?? null,
    dryRun: switches.has("--dry-run"),
    writeEntryKey,
    record,
  };
}

function checkRecordNetwork(network: EntryNetwork | null): void {
  if (network === "mainnet") throw new ExitUsageError("--record is for testnet only.");
}

/**
 * The network of this run: `--network`, else the one the recovery file
 * names, else testnet. The keys depend on it, so a file of the other network
 * than `--network` is refused: it would lead to other addresses, and to `No
 * camp is deployed` for a camp that exists.
 */
export function exitNetwork(
  o: Pick<ExitOptions, "network" | "record">,
  fromFile: string | null,
): EntryNetwork {
  if (fromFile !== null && fromFile !== "testnet" && fromFile !== "mainnet") {
    throw new ExitUsageError("The recovery file names an unknown network. Nothing was read.");
  }
  if (o.network !== null && fromFile !== null && o.network !== fromFile) {
    throw new ExitUsageError(
      `The recovery file is for ${fromFile}, not ${o.network}. Leave --network out.`,
    );
  }
  const network = o.network ?? fromFile ?? "testnet";
  if (o.record !== null) checkRecordNetwork(network);
  return network;
}

/** Whether `to` is a muxed M address (it carries its own memo ID). */
export const isMuxedAddress = (address: string): boolean => M_ADDRESS.test(address);

/** Refuses `--direct-soroban-transfer` to an account that requires a memo (SEP-29). */
export function checkDirectTransfer(memoRequired: boolean): void {
  if (memoRequired) {
    throw new ExitUsageError(
      "This account requires a memo (SEP-29). A Soroban transfer carries no memo, so a deposit sent this way is not credited. Nothing was signed.",
    );
  }
}

/**
 * Splits the secret input of the script: the first 24 words are the camp
 * words (unless they come from a file), and the next token is the fee
 * source's secret key when one is needed.
 */
export function splitSecretInput(
  text: string,
  needWords: boolean,
  needFeeKey: boolean,
): { words: string[] | null; feeKey: string | null } {
  const tokens = text.split(/\s+/).filter((t) => t !== "");
  const wanted = (needWords ? 24 : 0) + (needFeeKey ? 1 : 0);
  if (tokens.length !== wanted) {
    throw new ExitUsageError(
      `Expected ${needWords ? "24 camp words" : ""}${needWords && needFeeKey ? " and " : ""}${needFeeKey ? "the fee source's secret key" : ""} on standard input.`,
    );
  }
  return {
    words: needWords ? tokens.slice(0, 24) : null,
    feeKey: needFeeKey ? (tokens[wanted - 1] ?? null) : null,
  };
}
