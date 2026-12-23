/**
 * Warns in time that somebody has to pay for mainnet's storage (docs/MAINNET.md,
 * "Upkeep"):
 *
 *   npx tsx scripts/check-upkeep.ts
 *
 * It fails when a code entry or shared instance of `config/mainnet.json` has
 * under 60 days left, or when the network's stored contract state passes
 * 1.9 GB: rent is at its floor only below 2.0 GB. Read-only: it needs no key
 * and sends nothing. The `upkeep` workflow runs it every day.
 */
import { pathToFileURL } from "node:url";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { LEDGERS_PER_DAY } from "../packages/core/src/entry/time.ts";
import { isTransportError, unreachable } from "./cli.ts";
import { dateOf, liveUntils, readRecord, targets } from "./extend-ttl.ts";
import { rentFeePerKb, rentPrice } from "./mainnet-estimate.ts";

/** Days an entry must still have. */
export const MIN_DAYS = 60;
/** Stored contract state, in bytes, that calls for an earlier extension. */
export const MAX_STATE = 1_900_000_000n;
/** About 120 days: `extend-ttl.ts`' own default of 58 days would leave this check failing. */
const EXTEND_LEDGERS = 120 * LEDGERS_PER_DAY;

const gb = (bytes: bigint) => `${(Number(bytes) / 1e9).toFixed(2)} GB`;

/** What needs a person at ledger `latest`; empty when nothing does. */
export function upkeepProblems(
  entries: { label: string; liveUntil: number | null }[],
  latest: number,
  stateSize: bigint,
): string[] {
  const problems = entries.flatMap(({ label, liveUntil }) => {
    if (liveUntil === null) return [`${label}: not found on mainnet`];
    if (liveUntil < latest) return [`${label}: archived`];
    const left = liveUntil - latest;
    return left < MIN_DAYS * LEDGERS_PER_DAY
      ? [`${label}: ${String(Math.floor(left / LEDGERS_PER_DAY))} days left`]
      : [];
  });
  if (stateSize > MAX_STATE) {
    problems.push(`the network stores ${gb(stateSize)}; rent rises above 2.0 GB`);
  }
  return problems;
}

async function main(): Promise<void> {
  const chain = new Chain(NETWORKS.mainnet);
  const list = targets("mainnet", readRecord("mainnet"));
  const latest = (await chain.rpc.getLatestLedger()).sequence;
  const now = await chain.networkNow();
  const ends = await liveUntils(
    chain,
    list.map((t) => t.key),
  );
  const price = await rentPrice(chain);
  const entries = list.map((t, i) => ({ label: t.label, liveUntil: ends[i] ?? null }));
  const out = (line: string) => process.stdout.write(`${line}\n`);
  out(`mainnet        ledger ${String(latest)}`);
  for (const { label, liveUntil } of entries) {
    out(
      `${label.padEnd(52)} ${liveUntil === null ? "not found" : `live until ${String(liveUntil)} (${dateOf(liveUntil, latest, now)} UTC)`}`,
    );
  }
  out(`stored state   ${gb(price.stateSize)}, rent ${String(rentFeePerKb(price))} stroops per KB`);
  const problems = upkeepProblems(entries, latest, price.stateSize);
  if (problems.length > 0) {
    throw new Error(
      `${problems.join("\n")}\nPrice the extension with: npx tsx scripts/extend-ttl.ts --network mainnet --ledgers ${String(EXTEND_LEDGERS)} (add --confirm to pay it; see docs/MAINNET.md, "Upkeep")`,
    );
  }
  out(`ok: every entry has at least ${String(MIN_DAYS)} days left and the state is under 1.9 GB`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const line = isTransportError(error)
      ? unreachable(NETWORKS.mainnet.rpcUrl)
      : error instanceof Error
        ? error.message
        : String(error);
    process.stderr.write(`check-upkeep: ${line}\n`);
    process.exit(1);
  });
}
