/**
 * Keeps the shared contracts of a deployment alive: extends the time to
 * live of every uploaded wasm (code entry) and of every shared contract's
 * instance listed in `config/<network>.json`.
 *
 *   npx tsx scripts/extend-ttl.ts                       (testnet)
 *   npx tsx scripts/extend-ttl.ts --network mainnet      (dry run: reads and prices only)
 *   npx tsx scripts/extend-ttl.ts --network mainnet --confirm
 *
 * Why: Soroban archives an entry whose time to live runs out. The vault and
 * the factory extend their own code and instance when they are called; the
 * two verifiers, the swap guard, the spending-limit policy and the practice
 * token never do. An archived entry is restored by the next transaction that
 * needs it, which then pays the rent (docs/MAINNET.md, "Upkeep").
 *
 * Extending a time to live is permissionless and moves no money: whoever
 * pays the fee can do it. An entry is extended only when it would end within
 * `--ledgers` (default {@link DEFAULT_LEDGERS}, about 58 days at 5 s a
 * ledger) less one week, so a daily run sends nothing on most days. An
 * archived entry is restored first.
 *
 * Testnet: the fee is paid by a fresh friendbot account; no key from the
 * repository or the home directory is used. Mainnet: without `--confirm` the
 * script reads no secret and sends nothing; with it, the fee is paid by the
 * mainnet deployer key, read as `scripts/deploy.ts` reads it.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  Account,
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { LEDGERS_PER_DAY, LEDGER_SECONDS } from "../packages/core/src/entry/time.ts";
import { toDecimal } from "../packages/core/src/entry/units.ts";
import { fromHex } from "../packages/core/src/hex.ts";
import { isTransportError, txLink, unreachable } from "./cli.ts";
import { mainnetDeployerKey } from "./deploy-mainnet.ts";

/** Ledgers to keep ahead: about 58 days at 5 s a ledger. */
export const DEFAULT_LEDGERS = 1_000_000;
/** An entry is left alone while it lives at least this much less than the target: one week. */
export const TOP_UP_SLACK = 7 * LEDGERS_PER_DAY;

export const USAGE =
  "usage: tsx scripts/extend-ttl.ts [--network testnet|mainnet] [--ledgers N] [--confirm]";

export class ExtendUsageError extends Error {}

export interface ExtendOptions {
  network: "testnet" | "mainnet";
  ledgers: number;
  confirm: boolean;
}

/**
 * The command line. `--confirm` is for mainnet only; testnet always sends.
 * `--help` is answered before this (usage on standard output, exit 0).
 */
export function parseExtendArgs(argv: string[]): ExtendOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        network: { type: "string", default: "testnet" },
        ledgers: { type: "string" },
        confirm: { type: "boolean", default: false },
      },
    }));
  } catch {
    throw new ExtendUsageError(USAGE);
  }
  const network = values.network;
  if (network !== "testnet" && network !== "mainnet") throw new ExtendUsageError(USAGE);
  if (values.confirm && network !== "mainnet") {
    throw new ExtendUsageError(`--confirm is for mainnet only. ${USAGE}`);
  }
  const ledgers = values.ledgers === undefined ? DEFAULT_LEDGERS : Number(values.ledgers);
  if (!Number.isInteger(ledgers) || ledgers < 2 * TOP_UP_SLACK || ledgers > 3_000_000) {
    throw new ExtendUsageError(
      `--ledgers must be a whole number from ${String(2 * TOP_UP_SLACK)} to 3000000.`,
    );
  }
  return { network, ledgers, confirm: values.confirm };
}

/** One code or instance entry of the deployment. */
export interface Target {
  label: string;
  key: xdr.LedgerKey;
}

export interface DeploymentRecord {
  wasm: Record<string, string>;
  contracts: Record<string, string>;
  assets?: { ustry?: string };
}

/**
 * Every code entry (`wasm`) and every shared instance (`contracts`) of the
 * record; on testnet also the practice token's instance. On mainnet USTRY,
 * USDC and the pool belong to others and are left out.
 */
export function targets(network: "testnet" | "mainnet", record: DeploymentRecord): Target[] {
  const code = Object.entries(record.wasm).map(([name, hash]) => ({
    label: `code ${name}`,
    key: xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.from(fromHex(hash)) }),
    ),
  }));
  const instances = Object.entries(record.contracts);
  if (network === "testnet" && record.assets?.ustry !== undefined) {
    instances.push(["pUSTRY", record.assets.ustry]);
  }
  return [
    ...code,
    ...instances.map(([name, id]) => ({
      label: `instance ${name}`,
      key: xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(id).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      ),
    })),
  ];
}

export type Step = "keep" | "extend" | "restore" | "missing";

/**
 * What to do with an entry that lives until `liveUntil` (null when the RPC
 * has no such entry) at ledger `latest`, to keep it `ledgers` ahead.
 */
export function plan(liveUntil: number | null, latest: number, ledgers: number): Step {
  if (liveUntil === null) return "missing";
  if (liveUntil < latest) return "restore";
  return liveUntil >= latest + ledgers - TOP_UP_SLACK ? "keep" : "extend";
}

const out = (line: string) => process.stdout.write(`${line}\n`);

/** The date ledger `ledger` is reached, counted from `latest` at 5 s a ledger. */
export function dateOf(ledger: number, latest: number, nowSeconds: number): string {
  const ms = (nowSeconds + (ledger - latest) * LEDGER_SECONDS) * 1000;
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

/** The last ledger each entry lives to; null when the RPC has no such entry. */
export async function liveUntils(chain: Chain, keys: xdr.LedgerKey[]): Promise<(number | null)[]> {
  const { entries } = await chain.rpc.getLedgerEntries(...keys);
  return keys.map((key) => {
    const found = entries.find((e) => e.key.toXdr("base64") === key.toXdr("base64"));
    return found?.liveUntilLedgerSeq ?? null;
  });
}

/** An unsigned extend or restore transaction for `key`, prepared from a simulation. */
async function prepared(
  chain: Chain,
  source: Account,
  key: xdr.LedgerKey,
  step: "extend" | "restore",
  ledgers: number,
) {
  const data = new SorobanDataBuilder();
  if (step === "extend") data.setReadOnly([key]);
  else data.setReadWrite([key]);
  const tx = (await chain.builder(source))
    .setSorobanData(data.build())
    .addOperation(
      step === "extend"
        ? Operation.extendFootprintTtl({ extendTo: ledgers })
        : Operation.restoreFootprint({}),
    )
    .build();
  const sim = await chain.rpc.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation returned no result");
  return rpc.assembleTransaction(tx, sim).build();
}

async function sourceAccount(chain: Chain, address: string): Promise<Account> {
  try {
    return await chain.rpc.getAccount(address);
  } catch {
    return new Account(address, "0");
  }
}

export function readRecord(network: string): DeploymentRecord {
  const file = new URL(`../config/${network}.json`, import.meta.url);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeploymentRecord;
  } catch {
    throw new ExtendUsageError(`No deployment record config/${network}.json.`);
  }
}

async function main(argv: string[]): Promise<void> {
  const o = parseExtendArgs(argv);
  const record = readRecord(o.network);
  const chain = new Chain(NETWORKS[o.network]);
  const list = targets(o.network, record);
  const latest = (await chain.rpc.getLatestLedger()).sequence;
  const now = await chain.networkNow();
  const before = await liveUntils(
    chain,
    list.map((t) => t.key),
  );
  const steps = before.map((l) => plan(l, latest, o.ledgers));
  out(`network        ${o.network}, ledger ${String(latest)}`);
  out(
    `target         live until at least ledger ${String(latest + o.ledgers - TOP_UP_SLACK)} (about ${dateOf(latest + o.ledgers - TOP_UP_SLACK, latest, now)} UTC)`,
  );
  list.forEach((t, i) => {
    const l = before[i] ?? null;
    out(
      `before         ${t.label.padEnd(52)} ${l === null ? "not found" : `live until ${String(l)} (${dateOf(l, latest, now)} UTC)`}  -> ${steps[i] ?? ""}`,
    );
  });
  const missing = list.filter((_, i) => steps[i] === "missing");
  if (missing.length > 0) {
    throw new Error(`not found on ${o.network}: ${missing.map((t) => t.label).join(", ")}`);
  }
  const work = list.flatMap((t, i) => {
    const step = steps[i];
    return step === "extend" || step === "restore" ? [{ ...t, step }] : [];
  });
  if (work.length === 0) {
    out("Nothing to do: every entry lives past the target.");
    return;
  }

  let payer: Keypair | null = null;
  if (o.network === "testnet") {
    payer = Keypair.random();
    await chain.friendbot(payer.publicKey());
    out(`fee payer      ${payer.publicKey()} (fresh friendbot account)`);
  } else if (o.confirm) {
    payer = mainnetDeployerKey();
    out(`fee payer      ${payer.publicKey()} (mainnet deployer)`);
  }

  const priceFrom = await sourceAccount(
    chain,
    payer?.publicKey() ??
      (record as { deployer?: string }).deployer ??
      Keypair.random().publicKey(),
  );
  let total = 0n;
  for (const w of work) {
    // A restore must land before the extension of the same entry is simulated.
    const steps: ("extend" | "restore")[] =
      w.step === "restore" ? ["restore", "extend"] : ["extend"];
    for (const step of steps) {
      if (payer === null) {
        const tx = await prepared(chain, priceFrom, w.key, step, o.ledgers);
        total += BigInt(tx.fee);
        out(
          `would ${step.padEnd(8)} ${w.label.padEnd(52)} fee at most ${toDecimal(BigInt(tx.fee))} XLM`,
        );
        break; // An extension after a restore cannot be priced before the restore lands.
      }
      const account = await chain.rpc.getAccount(payer.publicKey());
      const tx = await prepared(chain, account, w.key, step, o.ledgers);
      tx.sign(payer);
      const result = await chain.send(tx);
      total += BigInt(tx.fee);
      out(
        `${step.padEnd(14)} ${w.label.padEnd(52)} fee at most ${toDecimal(BigInt(tx.fee))} XLM  ${txLink(o.network, result.hash)}`,
      );
    }
  }
  if (payer === null) {
    out(
      `total          at most ${toDecimal(total)} XLM. Dry run: nothing was signed or sent; add --confirm to send.`,
    );
    return;
  }
  const after = await liveUntils(
    chain,
    list.map((t) => t.key),
  );
  const latestAfter = (await chain.rpc.getLatestLedger()).sequence;
  const nowAfter = await chain.networkNow();
  list.forEach((t, i) => {
    const l = after[i] ?? null;
    out(
      `after          ${t.label.padEnd(52)} ${l === null ? "not found" : `live until ${String(l)} (${dateOf(l, latestAfter, nowAfter)} UTC)`}`,
    );
  });
  out(`total          fees declared at most ${toDecimal(total)} XLM`);
}

/** The one line printed for a failed run: no stack, and a plain line when the network is down. */
export function failureLine(err: unknown, network: "testnet" | "mainnet"): string {
  if (isTransportError(err)) {
    return unreachable(
      NETWORKS[network].rpcUrl,
      "the run stopped; an extension printed above with a link has landed",
    );
  }
  return `extend-ttl: ${err instanceof Error ? err.message : String(err)}`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
  } else {
    main(argv).catch((err: unknown) => {
      if (err instanceof ExtendUsageError) {
        process.stderr.write(`${err.message}\n`);
        process.exit(2);
      }
      process.stderr.write(`${failureLine(err, parseExtendArgs(argv).network)}\n`);
      process.exit(1);
    });
  }
}
