/**
 * The pure steps of `scripts/exit.ts` that read the user's files and check
 * a destination before anything is signed. Unit-tested in exit-input.test.ts.
 */
import { ExitUsageError, splitSecretInput } from "../packages/core/src/entry/exit.ts";
import { toDecimal } from "../packages/core/src/entry/units.ts";

export const EXIT_USAGE = `usage: npm run exit -- [--network testnet|mainnet] [--words-file <file>]
                     [--to <exchange G or M> (--memo <memo> | --no-memo)] [--as-usdc]
                     [--entry-only] [--fee-source <G> [--fee-source-key-file <file>]]
                     [--direct-soroban-transfer <G>] [--rpc <url>] [--horizon <url>] [--dry-run]
                     [--record <file>]
       npm run exit -- --write-entry-key <new file> [--network ...] [--words-file <file>]

--words-file takes the recovery file the app saved (bondfire-camp-*.json) or a
text file with the 24 words. Without it the words are read from standard input.
--network is not needed with a recovery file, which names its network; without
either it is testnet.
--record names another testnet deployment record than config/testnet.json.
The guide is docs/EXIT.md.`;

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
