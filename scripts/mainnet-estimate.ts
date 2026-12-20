/**
 * Mainnet cost estimate, read-only: what each step of the mainnet deployment
 * and of the first team camp can cost in XLM. Nothing is signed or sent.
 * `scripts/deploy.ts --network mainnet` prints it before it does anything.
 *
 * Method, per kind of step:
 * - Wasm uploads (upper bound): simulated on mainnet itself, with the
 *   release wasm and a source account that does not exist (or the deployer,
 *   when known), and assembled exactly as the deploy script assembles them
 *   (simulation plus the instruction margin of `assembleWithMargin`). The
 *   figure is the most the transaction can be charged: inclusion fee plus
 *   declared resource fee.
 * - Contract instantiations (upper bound): they cannot be simulated on
 *   mainnet before the wasm is uploaded there, so they are simulated on
 *   testnet against the same wasm (already uploaded there by the testnet
 *   deployment, same SHA-256) and the whole fee is scaled by the rent bound
 *   factor below. When testnet cannot be read, a fixed bound is used instead
 *   (`FALLBACK_INSTANTIATION`), so a testnet outage does not block a mainnet
 *   deployment.
 * - Team camp and first keeper buy (estimate, not a bound): the fees charged
 *   to the real testnet transactions in docs/COSTS.md, with their rent part
 *   scaled by the rent bound factor. Those transactions ran against the
 *   testnet pool code and the practice token contract; mainnet uses another
 *   pool wasm and the USTRY asset contract, so the footprint and the
 *   non-rent resources differ.
 *
 * Rent bound factor. Most of a Soroban fee is rent for new ledger entries.
 * Two network settings that matter differ between testnet and mainnet: the
 * minimum lifetime of a new persistent and of a new temporary entry
 * (`min_persistent_ttl`, `min_temporary_ttl`, read from each network), and
 * the rent price per byte and ledger, which follows each network's state
 * size. The price ratio is measured on one identical ledger entry: the
 * Aquarius pool code, uploaded with the same hash (so the same size) on both
 * networks. On each network an `ExtendFootprintTTL` of that entry is
 * simulated to two lifetimes the same number of ledgers apart; the difference
 * of the two fees is pure rent for the same bytes over the same ledgers, so
 * the mainnet difference over the testnet one is the price ratio, with no
 * entry size involved (temporary entries use the same price with a divisor
 * that is equal on both networks). A testnet rent figure times
 * `max(1, persistent min ratio, temporary min ratio) x price ratio`, each
 * ratio mainnet over testnet, is then an upper bound of the same rent on
 * mainnet: a new entry pays for at most that many times the ledgers, at that
 * price ratio. Everything that is not rent (instructions, bytes, transaction
 * size) is priced the same on both networks today (`stellar network
 * settings`), and for simulated instantiations, where the split is unknown,
 * the whole fee is scaled.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

import { Chain, NETWORKS, assembleWithMargin } from "../packages/core/src/chain.ts";
import { fromHex } from "../packages/core/src/hex.ts";
import { addr, bytes, i128, struct, u32 } from "../packages/core/src/scval.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const STROOPS = 10_000_000;

/** The wasm uploaded on mainnet, in upload order (no practice token). */
export const MAINNET_WASM = [
  "bondfire_verifier_ml_dsa_65",
  "bondfire_verifier_lms",
  "bondfire_swap_guard",
  "multisig_spending_limit_policy_example",
  "bondfire_vault",
  "bondfire_factory",
] as const;

/**
 * Real testnet transactions (docs/COSTS.md, read from the chain on
 * 20 Dec 2026): stroops charged and the rent part of them.
 */
const TESTNET_REFERENCE = [
  {
    step: "team camp: deploy the camp (owner's entry wallet pays)",
    tx: "042414dc4da3ff9cfc31cba39f4c40a2aaeb0457537f2b6c78cb209ec06dca17",
    charged: 1_735_231,
    rent: 1_694_643,
  },
  {
    step: "team camp: first USDC sweep into the camp (entry wallet pays)",
    tx: "bd1585555862d72febc8441a86f32ef5fcfa8ee75ec63ce2dc38352174910392",
    charged: 698_628,
    rent: 691_193,
  },
  {
    step: "team camp: grant the keeper's pass (entry wallet pays)",
    tx: "c4840645f2cada2cd8644359bbde86a6b315d694afa625be253444034c51bf14",
    charged: 8_003_399,
    rent: 7_947_717,
  },
  {
    step: "first keeper buy (the keeper's fee payer pays)",
    tx: "5256b49b4c0d9422486e0e9539a53a2818e28843fb67469f7dc4180704733201",
    charged: 11_874_411,
    rent: 11_835_402,
  },
] as const;

export interface CostLine {
  step: string;
  stroops: number;
  /** "bound": the most it can cost; "estimate": a scaled testnet figure. */
  kind: "bound" | "estimate";
  method: string;
  /** Who pays: the deployer, or the camp's own accounts. */
  payer: "deployer" | "camp";
}

/** The rent bound factor and how it was measured. */
export interface RentBound {
  /** Minimum lifetimes of new [persistent, temporary] entries, in ledgers. */
  minTtlMainnet: [number, number];
  minTtlTestnet: [number, number];
  /** Code entry extended on both networks, and the rent of the same extension on each. */
  probe: { wasmHash: string; ledgers: number; mainnet: number; testnet: number };
  priceRatio: number;
  factor: number;
}

export interface Estimate {
  lines: CostLine[];
  /** Null when testnet could not be read; `testnetError` then says why. */
  rent: RentBound | null;
  testnetError: string | null;
  inclusionFeeP90: string;
}

/**
 * Aquarius pool wasm uploaded with the same hash on mainnet and on testnet
 * (the mainnet pool's code and the testnet pool's code): identical code
 * entries to measure the rent price ratio on.
 */
export const SHARED_CODE = [
  "ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5",
  "bc9664e66f4d73eddb2657965e64fa4e99d3cc1455c14f89beee7ba0a086586b",
] as const;

/**
 * Fixed upper bound per contract instantiation, used when testnet cannot be
 * read: 0.5 XLM, about 16 times the measured bound of a shared contract
 * (0.03 XLM) and 2.5 times that of the factory (0.20 XLM) on 20 Dec 2026.
 */
export const FALLBACK_INSTANTIATION = 5_000_000;

const xlm = (stroops: number) => (stroops / STROOPS).toFixed(4);

interface Archival {
  minPersistentTtl: number;
  minTemporaryTtl: number;
  maxEntryTtl: number;
}

/** The state archival settings of `chain`. */
async function archival(chain: Chain): Promise<Archival> {
  const key = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingStateArchival,
    }),
  );
  const res = await chain.rpc.getLedgerEntries(key);
  const entry = res.entries[0];
  const setting = entry?.val.type === "configSetting" ? entry.val.configSetting : undefined;
  if (setting?.type !== "configSettingStateArchival") {
    throw new Error(`no state archival setting on ${chain.network.name}`);
  }
  return setting.stateArchivalSettings;
}

/** Ledgers left before the code entry `hash` expires on `chain`, or null if it is not there. */
async function codeRemaining(chain: Chain, hash: string): Promise<number | null> {
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(fromHex(hash)) }),
  );
  const [entry, latest] = await Promise.all([
    chain.rpc.getLedgerEntries(key).then((r) => r.entries[0]),
    chain.rpc.getLatestLedger(),
  ]);
  if (entry?.liveUntilLedgerSeq === undefined) return null;
  return entry.liveUntilLedgerSeq - latest.sequence;
}

/** Simulated resource fee of extending the code entry `hash` on `chain` to `extendTo` ledgers. */
async function extendFee(chain: Chain, hash: string, extendTo: number): Promise<number> {
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(fromHex(hash)) }),
  );
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly([key]).build())
    .setTimeout(30)
    .build();
  const sim = await chain.rpc.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`rent probe failed on ${chain.network.name}`);
  }
  return Number(sim.minResourceFee);
}

/**
 * The rent price ratio, mainnet over testnet, measured on one code entry
 * present on both networks (see the header).
 */
async function rentPriceRatio(
  mainnet: Chain,
  testnet: Chain,
  maxTtl: number,
): Promise<RentBound["probe"] & { ratio: number }> {
  let best: { hash: string; from: number } | null = null;
  for (const hash of SHARED_CODE) {
    const [m, t] = await Promise.all([codeRemaining(mainnet, hash), codeRemaining(testnet, hash)]);
    if (m === null || t === null) continue;
    const from = Math.max(m, t) + 2_000;
    if (best === null || from < best.from) best = { hash, from };
  }
  const to = maxTtl - 1_000;
  if (best === null || to - best.from < 20_000) {
    throw new Error("no code entry on both networks to measure the rent price ratio with");
  }
  const { hash, from } = best;
  const [m0, m1, t0, t1] = await Promise.all([
    extendFee(mainnet, hash, from),
    extendFee(mainnet, hash, to),
    extendFee(testnet, hash, from),
    extendFee(testnet, hash, to),
  ]);
  const rentMainnet = m1 - m0;
  const rentTestnet = t1 - t0;
  if (rentMainnet <= 0 || rentTestnet <= 0) throw new Error("rent probe gave no rent difference");
  return {
    wasmHash: hash,
    ledgers: to - from,
    mainnet: rentMainnet,
    testnet: rentTestnet,
    ratio: rentMainnet / rentTestnet,
  };
}

async function simulateFee(chain: Chain, source: string, op: xdr.Operation): Promise<number> {
  const account = await chain.rpc.getAccount(source).catch(() => new Account(source, "0"));
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await chain.rpc.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation returned no result");
  return Number(assembleWithMargin(tx, sim).fee);
}

interface TestnetRecord {
  wasm: Record<string, string>;
  contracts: {
    mldsaVerifier: string;
    lmsVerifier: string;
    swapGuard: string;
    spendingLimit: string;
    factory: string;
  };
  assets: { usdc: string; ustry: string };
  pool: { address: string; usdcIdx: number; ustryIdx: number };
}

/** The contracts a mainnet deployment instantiates, in order, by wasm name. */
const INSTANTIATED = [
  "bondfire_verifier_ml_dsa_65",
  "bondfire_verifier_lms",
  "bondfire_swap_guard",
  "multisig_spending_limit_policy_example",
  "bondfire_factory",
] as const;

/**
 * The rent bound and the instantiation and team camp lines, all of which
 * need testnet. Throws when testnet cannot be read.
 */
async function testnetPart(
  mainnet: Chain,
  testnet: Chain,
  mainnetArchival: Archival,
  expectedHashes: Record<string, string>,
): Promise<{ rent: RentBound; lines: CostLine[] }> {
  const testnetRecord = JSON.parse(
    readFileSync(join(ROOT, "config", "testnet.json"), "utf8"),
  ) as TestnetRecord;
  const testnetArchival = await archival(testnet);
  const probe = await rentPriceRatio(
    mainnet,
    testnet,
    Math.min(mainnetArchival.maxEntryTtl, testnetArchival.maxEntryTtl),
  );
  const minTtlMainnet: [number, number] = [
    mainnetArchival.minPersistentTtl,
    mainnetArchival.minTemporaryTtl,
  ];
  const minTtlTestnet: [number, number] = [
    testnetArchival.minPersistentTtl,
    testnetArchival.minTemporaryTtl,
  ];
  const factor =
    Math.max(1, minTtlMainnet[0] / minTtlTestnet[0], minTtlMainnet[1] / minTtlTestnet[1]) *
    probe.ratio;
  const scale = Math.max(1, factor);
  const lines: CostLine[] = [];

  // Instantiations, simulated on testnet against the same wasm.
  const testnetSource = Keypair.random().publicKey();
  const c = testnetRecord.contracts;
  const args: Record<(typeof INSTANTIATED)[number], xdr.ScVal[]> = {
    bondfire_verifier_ml_dsa_65: [],
    bondfire_verifier_lms: [],
    bondfire_swap_guard: [],
    multisig_spending_limit_policy_example: [],
    bondfire_factory: [
      bytes(fromHex(expectedHashes["bondfire_vault"] ?? "")),
      struct({
        mldsa_verifier: addr(c.mldsaVerifier),
        lms_verifier: addr(c.lmsVerifier),
        spending_limit: addr(c.spendingLimit),
        swap_guard: addr(c.swapGuard),
        pool: addr(testnetRecord.pool.address),
        usdc: addr(testnetRecord.assets.usdc),
        ustry: addr(testnetRecord.assets.ustry),
        usdc_idx: u32(testnetRecord.pool.usdcIdx),
        ustry_idx: u32(testnetRecord.pool.ustryIdx),
        max_weekly_limit: i128(1_000_000_000n),
      }),
    ],
  };
  for (const name of INSTANTIATED) {
    const hash = expectedHashes[name];
    if (hash === undefined || testnetRecord.wasm[name] !== hash) {
      throw new Error(`testnet has no upload of ${name} with the hash in wasm/SHA256SUMS`);
    }
    const fee = await simulateFee(
      testnet,
      testnetSource,
      Operation.createCustomContract({
        address: new Address(testnetSource),
        wasmHash: fromHex(hash),
        constructorArgs: args[name],
      }),
    );
    lines.push({
      step: `instantiate ${name}`,
      stroops: Math.ceil(fee * scale),
      kind: "bound",
      method: `testnet simulation ${fee} x ${scale.toFixed(3)}`,
      payer: "deployer",
    });
  }

  for (const r of TESTNET_REFERENCE) {
    lines.push({
      step: r.step,
      stroops: Math.ceil(r.charged - r.rent + r.rent * factor),
      kind: "estimate",
      method: `testnet tx ${r.tx.slice(0, 8)}: ${r.charged - r.rent} + rent ${r.rent} x ${factor.toFixed(3)}`,
      payer: "camp",
    });
  }
  return {
    rent: { minTtlMainnet, minTtlTestnet, probe, priceRatio: probe.ratio, factor },
    lines,
  };
}

/**
 * The estimate. `deployer` is the mainnet deployer's public key when known
 * (uploads are then simulated with it as source); otherwise a random,
 * nonexistent account is used. Testnet is read for the instantiations, the
 * rent bound and the team camp lines; if that fails, the instantiations get
 * the fixed bound and the team camp lines are left out.
 */
export async function estimateMainnetCost(
  deployer?: string,
  testnet = new Chain(NETWORKS.testnet),
): Promise<Estimate> {
  const expectedHashes = readWasmSums();
  const wasm = checkedWasm(MAINNET_WASM);
  const mainnet = new Chain(NETWORKS.mainnet);
  const [mainnetArchival, feeStats] = await Promise.all([
    archival(mainnet),
    mainnet.rpc.getFeeStats(),
  ]);
  const lines: CostLine[] = [];
  const source = deployer ?? Keypair.random().publicKey();

  for (const name of MAINNET_WASM) {
    const fee = await simulateFee(
      mainnet,
      source,
      Operation.uploadContractWasm({ wasm: wasm.get(name) ?? new Uint8Array() }),
    );
    lines.push({
      step: `upload ${name}`,
      stroops: fee,
      kind: "bound",
      method: "mainnet simulation",
      payer: "deployer",
    });
  }

  let rent: RentBound | null = null;
  let testnetError: string | null = null;
  try {
    const part = await testnetPart(mainnet, testnet, mainnetArchival, expectedHashes);
    rent = part.rent;
    lines.push(...part.lines);
  } catch (err) {
    testnetError = err instanceof Error ? err.message : String(err);
    for (const name of INSTANTIATED) {
      lines.push({
        step: `instantiate ${name}`,
        stroops: FALLBACK_INSTANTIATION,
        kind: "bound",
        method: "fixed bound, testnet unavailable",
        payer: "deployer",
      });
    }
  }
  return { lines, rent, testnetError, inclusionFeeP90: feeStats.sorobanInclusionFee.p90 };
}

/** Prints an estimate as a table. */
export function printEstimate(e: Estimate, out: (line: string) => void): void {
  const r = e.rent;
  if (r === null) {
    out(`testnet could not be read (${e.testnetError ?? "unknown error"}):`);
    out(
      `  instantiations use the fixed bound of ${xlm(FALLBACK_INSTANTIATION)} XLM each; no team camp estimate`,
    );
  } else {
    out(
      `rent: min TTL persistent/temporary ${r.minTtlMainnet.join("/")} ledgers on mainnet, ` +
        `${r.minTtlTestnet.join("/")} on testnet; price ratio ${r.priceRatio.toFixed(4)} ` +
        `(extending code ${r.probe.wasmHash.slice(0, 8)} by ${r.probe.ledgers} ledgers: ` +
        `${r.probe.mainnet} stroops on mainnet, ${r.probe.testnet} on testnet); ` +
        `rent bound factor ${r.factor.toFixed(3)}`,
    );
  }
  out(
    `mainnet Soroban inclusion fee p90: ${e.inclusionFeeP90} stroops (the figures below include 100)`,
  );
  for (const payer of ["deployer", "camp"] as const) {
    const lines = e.lines.filter((x) => x.payer === payer);
    if (lines.length === 0) continue;
    let sum = 0;
    out(payer === "deployer" ? "paid by the deployer:" : "paid by the team camp's accounts:");
    for (const l of lines) {
      sum += l.stroops;
      out(`  ${xlm(l.stroops).padStart(9)} XLM  ${l.kind.padEnd(8)}  ${l.step}  (${l.method})`);
    }
    const kind = lines.every((l) => l.kind === "bound") ? "upper bound" : "estimate";
    out(`  ${xlm(sum).padStart(9)} XLM  total, ${kind}`);
  }
  if (e.lines.some((l) => l.kind === "estimate")) {
    out(
      "  (estimates: scaled from testnet transactions against the testnet pool code and the " +
        "practice token; the mainnet pool wasm and the USTRY asset contract differ)",
    );
  }
}
