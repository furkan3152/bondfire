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
 * - Team camp and first keeper buy (estimate, not a bound): calculated from
 *   real testnet transactions of the rehearsal against the mainnet pool's
 *   code and a classic bond asset (docs/MAINNET.md, "Rehearsal"). What is
 *   not rent is priced the same on both networks and is taken as charged.
 *   The rent is priced anew with mainnet's own settings: the bytes of each
 *   entry the transaction creates, for mainnet's minimum lifetime of a new
 *   entry, and the bytes by which an entry the camp already has grows (its
 *   own instance by the pass's rules, the spending limit's record by a buy),
 *   for what is left of that lifetime: all of it on a new camp. The extensions a testnet transaction also pays for do not happen
 *   on a new mainnet camp: its entries start with about 120 days, more than
 *   the contracts extend them to.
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
import { ceilDiv, maxBig } from "../packages/core/src/entry/units.ts";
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
 * Transactions of the rehearsal of 22 Dec 2026 with the final contracts (one
 * camp, read from the chain): the stroops charged that are not rent, the
 * bytes of the persistent and temporary ledger entries each created, and the
 * bytes by which a persistent entry it found there grew.
 */
export const REHEARSAL = [
  {
    step: "team camp: deploy the camp (owner's entry wallet pays)",
    tx: "f5c213b62299f6cb6b4aaac562a20514d0041281a4526f613e788bf8bb15044d",
    other: 41_565,
    persistent: 2_356,
    temporary: 0,
    grown: 0,
  },
  {
    step: "team camp: grant the keeper's pass (entry wallet pays)",
    tx: "b3e87a1201fcf7a10fe9d78d4545be9edaf500794f57ca20221e89c43794b087",
    other: 56_399,
    persistent: 2_928,
    temporary: 72,
    grown: 480,
  },
  {
    step: "team camp: first USDC sweep into the camp (entry wallet pays)",
    tx: "860599181781d30ad9b7c4a61d67e45d738545e1cfd16f1f5d37f3456777285f",
    other: 7_890,
    persistent: 224,
    temporary: 0,
    grown: 0,
  },
  {
    step: "first keeper buy (the keeper's fee payer pays)",
    tx: "b2e91e8319de9714a388a1cef959c5d292db73d8102ad3ff845f41b9b7ff9990",
    other: 40_228,
    persistent: 448,
    temporary: 72,
    grown: 80,
  },
] as const;

/** The network settings the rent price follows. */
export interface RentPrice {
  /** Average size of the live Soroban state and its target, bytes. */
  stateSize: bigint;
  target: bigint;
  low: bigint;
  high: bigint;
  growth: bigint;
}

/** The protocol's floor of the rent price, stroops per KB. */
const MIN_RENT_FEE_PER_KB = 1_000n;

/**
 * The network's rent price in stroops per KB (before the rent rate
 * denominators): it grows in a line with the state size up to the target
 * and `growth` times faster above it, and is never below 1,000 (soroban-env-host,
 * `compute_rent_write_fee_per_1kb`).
 */
export function rentFeePerKb(p: RentPrice): bigint {
  const slope = p.high - p.low;
  const fee =
    p.stateSize < p.target
      ? ceilDiv(slope * p.stateSize, p.target) + p.low
      : ceilDiv(slope * (p.stateSize - p.target) * p.growth, p.target) + p.high;
  return maxBig(fee, MIN_RENT_FEE_PER_KB);
}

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
 * (the mainnet pool's code and the code Bondfire's testnet pool started
 * with): identical code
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

/**
 * The bound of an instantiation simulated on testnet at `fee`: scaled, and at
 * most {@link FALLBACK_INSTANTIATION}. Testnet's rent price can rise far
 * above mainnet's (from 22 Dec 2026 its state is over its target size);
 * `scale` is never under 1, so without the cap that price would end up in the
 * mainnet figures.
 */
export function instantiationBound(
  fee: number,
  scale: number,
): { stroops: number; method: string } {
  const scaled = Math.ceil(fee * scale);
  const method = `testnet simulation ${fee} x ${scale.toFixed(3)}`;
  return scaled <= FALLBACK_INSTANTIATION
    ? { stroops: scaled, method }
    : { stroops: FALLBACK_INSTANTIATION, method: `fixed bound; ${method} is above it` };
}

const xlm = (stroops: number) => (stroops / STROOPS).toFixed(4);

interface Archival {
  minPersistentTtl: number;
  minTemporaryTtl: number;
  maxEntryTtl: number;
  persistentRentRateDenominator: bigint;
  tempRentRateDenominator: bigint;
}

/** One network setting of `chain`. */
async function setting(chain: Chain, configSettingId: xdr.ConfigSettingId) {
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }));
  const entry = (await chain.rpc.getLedgerEntries(key)).entries[0];
  return entry?.val.type === "configSetting" ? entry.val.configSetting : undefined;
}

/** The rent price settings of `chain`. */
export async function rentPrice(chain: Chain): Promise<RentPrice> {
  const id = xdr.ConfigSettingId;
  const [cost, window] = await Promise.all([
    setting(chain, id.configSettingContractLedgerCostV0),
    setting(chain, id.configSettingLiveSorobanStateSizeWindow),
  ]);
  if (
    cost?.type !== "configSettingContractLedgerCostV0" ||
    window?.type !== "configSettingLiveSorobanStateSizeWindow"
  ) {
    throw new Error(`no rent price settings on ${chain.network.name}`);
  }
  const c = cost.contractLedgerCost;
  const sizes = window.liveSorobanStateSizeWindow;
  return {
    stateSize: sizes.reduce((a, b) => a + b, 0n) / BigInt(sizes.length),
    target: c.sorobanStateTargetSizeBytes,
    low: c.rentFee1KbSorobanStateSizeLow,
    high: c.rentFee1KbSorobanStateSizeHigh,
    growth: BigInt(c.sorobanStateRentFeeGrowthFactor),
  };
}

/** The team camp and first buy lines (see the header), at `perKb` stroops per KB of rent. */
export function campLines(
  perKb: bigint,
  ttl: Pick<
    Archival,
    | "minPersistentTtl"
    | "minTemporaryTtl"
    | "persistentRentRateDenominator"
    | "tempRentRateDenominator"
  >,
): CostLine[] {
  return REHEARSAL.map((r) => {
    const persistent =
      (BigInt(r.persistent + r.grown) * BigInt(ttl.minPersistentTtl) * perKb) /
      (1024n * ttl.persistentRentRateDenominator);
    const temporary =
      (BigInt(r.temporary) * BigInt(ttl.minTemporaryTtl) * perKb) /
      (1024n * ttl.tempRentRateDenominator);
    return {
      step: r.step,
      stroops: r.other + Number(persistent + temporary),
      kind: "estimate",
      method: `${r.persistent + r.temporary + r.grown} new bytes at ${perKb} stroops/KB; testnet tx ${r.tx.slice(0, 8)}`,
      payer: "camp",
    };
  });
}

/** The state archival settings of `chain`. */
async function archival(chain: Chain): Promise<Archival> {
  const archivalSetting = await setting(chain, xdr.ConfigSettingId.configSettingStateArchival);
  if (archivalSetting?.type !== "configSettingStateArchival") {
    throw new Error(`no state archival setting on ${chain.network.name}`);
  }
  return archivalSetting.stateArchivalSettings;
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

export async function simulateFee(
  chain: Chain,
  source: string,
  op: xdr.Operation,
): Promise<number> {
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
 * The rent bound and the instantiation lines, which need testnet. Throws when testnet cannot be read.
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
      ...instantiationBound(fee, scale),
      kind: "bound",
      payer: "deployer",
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
 * nonexistent account is used. Testnet is read for the instantiations and
 * the rent bound; if that fails, the instantiations get the fixed bound.
 */
export async function estimateMainnetCost(
  mainnet: Chain,
  deployer?: string,
  testnet = new Chain(NETWORKS.testnet),
): Promise<Estimate> {
  const expectedHashes = readWasmSums();
  const wasm = checkedWasm(MAINNET_WASM);
  const [mainnetArchival, feeStats, price] = await Promise.all([
    archival(mainnet),
    mainnet.rpc.getFeeStats(),
    rentPrice(mainnet),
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
  lines.push(...campLines(rentFeePerKb(price), mainnetArchival));
  return { lines, rent, testnetError, inclusionFeeP90: feeStats.sorobanInclusionFee.p90 };
}

/** Prints an estimate as a table. */
export function printEstimate(e: Estimate, out: (line: string) => void): void {
  const r = e.rent;
  if (r === null) {
    out(`testnet could not be read (${e.testnetError ?? "unknown error"}):`);
    out(`  instantiations use the fixed bound of ${xlm(FALLBACK_INSTANTIATION)} XLM each`);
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
      "  (estimates: the entries each step wrote in the testnet rehearsal, against the mainnet " +
        "pool's code and a classic bond, at mainnet's rent price)",
    );
  }
}
