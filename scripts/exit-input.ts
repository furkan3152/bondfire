/**
 * The pure steps of `scripts/exit.ts` that read the user's files and check
 * a destination before anything is signed. Unit-tested in exit-input.test.ts.
 */
import type { Chain } from "../packages/core/src/chain.ts";
import {
  ExitUsageError,
  parseExitArgs,
  splitSecretInput,
  type ExitOptions,
} from "../packages/core/src/entry/exit.ts";
import type { EntryNetwork } from "../packages/core/src/entry/funding.ts";
import { FEE_LIMIT } from "../packages/core/src/entry/preflight.ts";
import { freshNav } from "../packages/core/src/entry/nav.ts";
import { saleFloor, saleMinimum } from "../packages/core/src/entry/takeout.ts";
import { maxBig, toDecimal, toUnits } from "../packages/core/src/entry/units.ts";
import { readMainnetNav } from "../packages/core/src/nav.ts";

export const EXIT_USAGE = `usage: npm run exit -- [--network testnet|mainnet] [--words-file <file>]
                     [--to <exchange G or M> (--memo <memo> | --no-memo)] [--as-usdc]
                     [--sell-at-least <USDC>] [--max-fee <XLM>] [--entry-only] [--fee-source <G> [--fee-source-key-file <file>]]
                     [--direct-soroban-transfer <G>] [--rpc <url>] [--horizon <url>] [--dry-run]
                     [--record <file>]
       npm run exit -- --write-entry-key <new file> [--network ...] [--words-file <file>]

--words-file takes the recovery file the app saved (bondfire-camp-*.json) or a
text file with the 24 words. Without it the words are read from standard input.
--network is not needed with a recovery file, which names its network; without
either it is testnet.
--sell-at-least is the least USDC you accept for all the bonds in the entry
wallet together. Use it when the script keeps the bonds because the NAV cannot
be read or the price is under the usual minimum.
--max-fee is the most network fee you accept for one transaction. On mainnet the
script stops above 2 XLM without it.
--record names another testnet deployment record than config/testnet.json.
The guide is docs/EXIT.md.`;

/** Takes `flag <value>` or `flag=<value>` out of `argv`; null when it is not there. */
function takeOption(argv: string[], flag: string): string | null {
  let text: string | null = null;
  for (;;) {
    const i = argv.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
    if (i < 0) return text;
    if (text !== null) throw new ExitUsageError(`${flag} is given twice.`);
    const inline = argv[i] !== flag;
    text = (inline ? argv[i]?.slice(flag.length + 1) : argv[i + 1]) ?? "";
    argv.splice(i, inline ? 1 : 2);
  }
}

/** The amount of an option in base units; refuses zero and anything that is not an amount. */
function amountOf(flag: string, text: string, asset: string): bigint {
  let units = 0n;
  try {
    units = toUnits(text);
  } catch {
    // Refused below, like zero.
  }
  if (units === 0n) {
    throw new ExitUsageError(`${flag} needs an amount of ${asset} above zero, such as 24.5.`);
  }
  return units;
}

/**
 * The command line of `scripts/exit.ts`: the options of `parseExitArgs`,
 * `--sell-at-least` and `--max-fee`.
 */
export function readExitArgs(
  argv: readonly string[],
): ExitOptions & { sellAtLeast: bigint | null; maxFee: bigint | null } {
  const rest = [...argv];
  const least = takeOption(rest, "--sell-at-least");
  const fee = takeOption(rest, "--max-fee");
  const o = parseExitArgs(rest);
  if (least !== null && o.to === null) {
    throw new ExitUsageError("--sell-at-least needs --to <exchange address>.");
  }
  return {
    ...o,
    sellAtLeast: least === null ? null : amountOf("--sell-at-least", least, "USDC"),
    maxFee: fee === null ? null : amountOf("--max-fee", fee, "XLM"),
  };
}

/**
 * Whether this run pays a network fee over {@link FEE_LIMIT} for one
 * transaction: on mainnet only up to the owner's `--max-fee`, so that real
 * money is never spent on a high fee without a word. Testnet XLM is free.
 */
export function exitPaysFee(network: EntryNetwork, fee: bigint, maxFee: bigint | null): boolean {
  return network !== "mainnet" ? maxFee === null || fee <= maxFee : fee <= (maxFee ?? FEE_LIMIT);
}

/** The fresh USTRY NAV read through `chain`, the server `--rpc` names; null when there is none. */
export async function exitNav(chain: Chain): Promise<bigint | null> {
  try {
    return freshNav(await readMainnetNav(chain), Math.floor(Date.now() / 1000));
  } catch {
    return null;
  }
}

/**
 * The least USDC this run sells `bonds` for: the usual minimum, or with
 * `--sell-at-least` the owner's own, which replaces the NAV. The owner's
 * figure never lets a sale go for less than the pool's quote less 0.5%.
 */
export function exitSaleMinimum(
  network: EntryNetwork,
  bonds: bigint,
  quote: bigint | null,
  nav: bigint | null,
  sellAtLeast: bigint | null,
): { atLeast: bigint } | { atLeast: null; why: string } {
  if (sellAtLeast !== null) {
    return { atLeast: quote === null ? sellAtLeast : maxBig(sellAtLeast, saleFloor(quote)) };
  }
  const usual = saleMinimum(network, bonds, quote, nav);
  if (usual.atLeast !== null) return { atLeast: usual.atLeast };
  return {
    atLeast: null,
    why: usual.reason === "navUnavailable" ? "NAV unavailable" : "no quote",
  };
}

/**
 * The 24 words from the text of `--words-file`: the app's recovery file
 * (JSON with a `words` list) or plain text with the words separated by
 * spaces or new lines.
 */
export function wordsFromFile(text: string, file: string): string[] {
  let source = text;
  if (text.trimStart().startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ExitUsageError(`${file} is not a readable recovery file. Nothing was read.`);
    }
    const words = (parsed as { words?: unknown }).words;
    if (!Array.isArray(words) || !words.every((w) => typeof w === "string")) {
      throw new ExitUsageError(`${file} has no list of camp words. Nothing was read.`);
    }
    source = words.join(" ");
  }
  try {
    return splitSecretInput(source, true, false).words ?? [];
  } catch {
    throw new ExitUsageError(
      `${file} does not hold 24 camp words. Use the recovery file the app saved, or a text file with the 24 words.`,
    );
  }
}

/** What the app's recovery file says about where the camp is; nulls for a plain words file. */
export function recoveryFileOrigin(text: string): {
  network: string | null;
  factory: string | null;
} {
  let file: { network?: unknown; factory?: unknown } = {};
  if (text.trimStart().startsWith("{")) {
    try {
      file = JSON.parse(text) as typeof file;
    } catch {
      // `wordsFromFile` refuses it with the file's name.
    }
  }
  const word = (v: unknown) => (typeof v === "string" ? v : null);
  return { network: word(file.network), factory: word(file.factory) };
}

/** The short name of the bond on a network: `pUSTRY` (the testnet stand-in) or `USTRY`. */
export function bondName(label: string | undefined): string {
  const first = label?.trim().split(/\s+/)[0];
  return first === undefined || first === "" ? "USTRY" : first;
}

export interface ClassicAsset {
  code: string;
  issuer: string;
}

/**
 * Why an account cannot take what `--direct-soroban-transfer` or `--to`
 * would send it, or null when it can: the account must exist, and it must already trust
 * every classic asset (USDC, and USTRY on mainnet) of which a non-zero
 * amount moves. `trusted` lists the account's trustlines; null when the
 * account does not exist.
 */
export function directTransferProblem(
  destination: string,
  trusted: ClassicAsset[] | null,
  moving: { asset: ClassicAsset | null; amount: bigint; name: string }[],
): string | null {
  const nonZero = moving.filter((m) => m.amount > 0n);
  if (nonZero.length === 0) return null;
  if (trusted === null) {
    return `${destination} does not exist on this network. Fund it first. Nothing was signed.`;
  }
  const missing = nonZero.filter(
    (m) =>
      m.asset !== null &&
      !trusted.some((t) => t.code === m.asset?.code && t.issuer === m.asset.issuer),
  );
  if (missing.length === 0) return null;
  return `${destination} has no ${missing.map((m) => m.name).join(" or ")} trustline. Add it first. Nothing was signed.`;
}

/**
 * What a dry run with `--to` would send to the exchange: what the entry
 * wallet can send now, plus what the same run would first bring into it
 * (the camp's USDC and XLM, and the sale minimum for the bonds at the
 * current quote). Both amounts are "about": the real run prices the sale
 * again when it gets there, and the fees of the steps come out of the XLM.
 * `note` says where the amounts come from.
 */
export function dryRunSend(
  now: { usdc: bigint; xlm: bigint },
  fromCamp: { usdc: bigint; xlm: bigint },
  saleAtLeast: bigint | null,
): { usdc: bigint; xlm: bigint; note: string } {
  const sale = saleAtLeast ?? 0n;
  const parts = [`now ${toDecimal(now.usdc)} USDC and ${toDecimal(now.xlm)} XLM`];
  if (fromCamp.usdc > 0n || fromCamp.xlm > 0n) {
    parts.push(`${toDecimal(fromCamp.usdc)} USDC and ${toDecimal(fromCamp.xlm)} XLM from the camp`);
  }
  if (sale > 0n) parts.push(`${toDecimal(sale)} USDC from the sale, its minimum at today's quote`);
  return {
    usdc: now.usdc + fromCamp.usdc + sale,
    xlm: now.xlm + fromCamp.xlm,
    note: `(${parts.join(", + ")}; less the fees of the steps above)`,
  };
}
