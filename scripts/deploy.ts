/**
 * Deploys Bondfire from the committed release wasm in `wasm/` and writes the
 * deployment record `config/<network>.json`.
 *
 *   npx tsx scripts/deploy.ts testnet
 *   npx tsx scripts/deploy.ts testnet --replace-guard
 *   npx tsx scripts/deploy.ts testnet --replace-vault
 *   npx tsx scripts/deploy.ts --network mainnet [--deployer G...]   (dry run)
 *   npx tsx scripts/deploy.ts --network mainnet --confirm --agent-public-key FILE
 *
 * Both mainnet forms take `--rpc URL`, for a day when the default public RPC
 * is down (the network passphrase it answers is checked).
 *
 * On both networks every wasm file is checked against `wasm/SHA256SUMS`
 * before anything is sent, and every upload's on-chain hash is compared with
 * it afterwards.
 *
 * Testnet, all as real testnet transactions by one deployer account:
 * 1. uploads the wasm of the two verifiers, the swap guard, the
 *    OpenZeppelin spending-limit policy, the vault, the factory and the
 *    practice token, and deploys one instance of each shared contract;
 * 2. deploys `pUSTRY` (the labelled testnet stand-in for USTRY) with its
 *    whole supply minted to the deployer;
 * 3. buys real Circle testnet USDC and test AQUA on the testnet DEX;
 * 4. creates a pUSTRY/USDC pool through the Aquarius testnet router (the
 *    router's testnet pool code, bc9664e6..., with the same swap interface
 *    as the mainnet pool's code, ba2e2579...) and seeds it at the USTRY NAV
 *    read from the mainnet RedStone feed;
 * 5. deploys the factory with the network configuration.
 * The testnet deployer's secret key is read from `BONDFIRE_DEPLOYER_SECRET`
 * or from `~/.config/bondfire/testnet-deployer.secret` (created and
 * friendbot-funded on first use); it is never written to the repository.
 *
 * With `--replace-guard` only the swap guard and a factory that names it are
 * deployed; the verifiers, the spending limit, the vault wasm, pUSTRY and
 * the pool of the existing record stay. A camp keeps the guard it was made
 * with, so the old two are listed in the record under `replaced`. The old
 * guard and factory have no admin, so any account can do this. With
 * `--replace-vault` only the vault wasm is uploaded and a factory that pins
 * it is deployed; every other contract stays, and the old factory is listed.
 *
 * Mainnet (docs/MAINNET.md is the runbook): no practice token, no pool and
 * no DEX purchase. The real assets and pool are pinned in
 * `config/mainnet-inputs.json` and checked read-only against mainnet
 * (`scripts/mainnet-check.ts`) before any transaction is built. Without
 * `--confirm` the script only checks, estimates and prints the plan: it
 * reads no secret and sends nothing. With `--confirm` it reads the mainnet
 * deployer's secret from `BONDFIRE_MAINNET_DEPLOYER_SECRET` or from
 * `~/.config/bondfire/mainnet-deployer.secret` (never created by the script,
 * refused if it is inside the repository or readable by other users),
 * prints the plan and the balance, refuses if the balance is below the
 * estimate, waits ten seconds, then uploads the six Bondfire wasm, deploys
 * the four shared contracts and the factory. The record is written after
 * every transaction with `status: "partial"`, so a rerun after a failure
 * reuses what is already on chain (checked there) instead of paying again.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  scValToNative,
} from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { readMainnetNav } from "../packages/core/src/nav.ts";
import { ceilDiv, percentOf, toDecimal, toUnits } from "../packages/core/src/entry/units.ts";
import { addr, bytes, i128, str, struct, u128, u32, vec } from "../packages/core/src/scval.ts";
import { type MainnetOptions, deployMainnet } from "./deploy-mainnet.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const ROOT = new URL("..", import.meta.url).pathname;

// Pinned testnet and mainnet identifiers (SPEC 3.9, docs/DESIGN.md "Verified on day 0").
const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TESTNET_USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const TESTNET_AQUA_ISSUER = "GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER";
const TESTNET_AQUARIUS_ROUTER = "CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD";

const UNIT = 10_000_000n; // 7 decimals
const PUSTRY_SUPPLY = 1_000_000n * UNIT;
const POOL_FEE_FRACTION = 30; // 0.30%, as the mainnet pool
const MAX_WEEKLY_LIMIT = 100n * UNIT; // SPEC decision 12
const USDC_TARGET = 2_000n; // USDC per pool side, bought on the testnet DEX

function deployerKey(): Keypair {
  const fromEnv = process.env["BONDFIRE_DEPLOYER_SECRET"];
  if (fromEnv) return Keypair.fromSecret(fromEnv);
  const dir = join(homedir(), ".config", "bondfire");
  const file = join(dir, "testnet-deployer.secret");
  if (existsSync(file)) return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kp = Keypair.random();
  writeFileSync(file, kp.secret() + "\n", { mode: 0o600 });
  return kp;
}

function log(step: string, detail = ""): void {
  process.stdout.write(`${step}${detail ? `: ${detail}` : ""}\n`);
}

async function classic(
  chain: Chain,
  source: Keypair,
  ops: ReturnType<typeof Operation.changeTrust>[],
) {
  const account = await chain.horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  }).setTimeout(120);
  for (const op of ops) tx.addOperation(op);
  const built = tx.build();
  built.sign(source);
  const res = await chain.horizon.submitTransaction(built);
  return res.hash;
}

const TESTNET_WASM = [
  "bondfire_verifier_ml_dsa_65",
  "bondfire_verifier_lms",
  "bondfire_swap_guard",
  "multisig_spending_limit_policy_example",
  "bondfire_vault",
  "bondfire_factory",
  "bondfire_practice_token",
] as const;

/** The parts of `config/testnet.json` a factory's configuration is made of. */
interface FactoryRecord {
  wasm: Record<string, string>;
  contracts: Record<"mldsaVerifier" | "lmsVerifier" | "swapGuard" | "spendingLimit", string>;
  assets: { usdc: string; ustry: string };
  pool: { address: string; usdcIdx: number; ustryIdx: number };
  maxWeeklyLimit: string;
}

/** Deploys a factory for the vault wasm and the shared contracts `record` names. */
function deployFactory(chain: Chain, deployer: Keypair, record: FactoryRecord): Promise<string> {
  const { wasm, contracts, assets, pool } = record;
  const hash = (name: string): string => {
    const v = wasm[name];
    if (v === undefined) throw new Error(`no hash for ${name}`);
    return v;
  };
  return chain.deploy(deployer, hash("bondfire_factory"), [
    bytes(Buffer.from(hash("bondfire_vault"), "hex")),
    struct({
      mldsa_verifier: addr(contracts.mldsaVerifier),
      lms_verifier: addr(contracts.lmsVerifier),
      spending_limit: addr(contracts.spendingLimit),
      swap_guard: addr(contracts.swapGuard),
      pool: addr(pool.address),
      usdc: addr(assets.usdc),
      ustry: addr(assets.ustry),
      usdc_idx: u32(pool.usdcIdx),
      ustry_idx: u32(pool.ustryIdx),
      max_weekly_limit: i128(BigInt(record.maxWeeklyLimit)),
    }),
  ]);
}

/** What `--replace-guard` reads and changes in `config/testnet.json`; the rest is kept. */
export interface TestnetRecord extends FactoryRecord {
  contracts: FactoryRecord["contracts"] & { factory: string };
  replaced?: Replaced[];
}
export interface Replaced {
  at: string;
  /** The account that deployed the new two. */
  by: string;
  factory: string;
  /** With `--replace-guard`: the old guard and its wasm. */
  swapGuard?: string;
  swapGuardWasm?: string;
  /** With `--replace-vault`: the vault wasm the old factory deploys. */
  vaultWasm?: string;
}

const GUARD = "bondfire_swap_guard";
const VAULT = "bondfire_vault";

/**
 * Why `changed` of `record` cannot be replaced on its own; null when it can:
 * every other wasm must be the committed one, and this one must not.
 */
export function replaceProblem(
  record: TestnetRecord,
  sums: Record<string, string>,
  changed: typeof GUARD | typeof VAULT = GUARD,
): string | null {
  const other = TESTNET_WASM.find((name) => name !== changed && record.wasm[name] !== sums[name]);
  if (other !== undefined) return `${other} changed too: run the full testnet deploy`;
  if (record.wasm[changed] === sums[changed]) return `testnet already runs this ${changed}`;
  return null;
}

/** `record` with the new guard and factory, and the old two under `replaced`. */
export function withNewGuard(
  record: TestnetRecord,
  next: { at: string; by: string; factory: string; swapGuard: string; swapGuardWasm: string },
): TestnetRecord {
  const { factory, swapGuard } = record.contracts;
  const old = { factory, swapGuard, swapGuardWasm: record.wasm[GUARD] ?? "" };
  return {
    ...record,
    wasm: { ...record.wasm, [GUARD]: next.swapGuardWasm },
    contracts: { ...record.contracts, factory: next.factory, swapGuard: next.swapGuard },
    replaced: [...(record.replaced ?? []), { at: next.at, by: next.by, ...old }],
  };
}

/** `record` with the new vault wasm and factory, and the old factory under `replaced`. */
export function withNewVault(
  record: TestnetRecord,
  next: { at: string; by: string; factory: string; vaultWasm: string },
): TestnetRecord {
  const old = { factory: record.contracts.factory, vaultWasm: record.wasm[VAULT] ?? "" };
  return {
    ...record,
    wasm: { ...record.wasm, [VAULT]: next.vaultWasm },
    contracts: { ...record.contracts, factory: next.factory },
    replaced: [...(record.replaced ?? []), { at: next.at, by: next.by, ...old }],
  };
}

/** Uploads the one changed wasm of the testnet record, after checking that it is the only one. */
async function uploadChanged(changed: typeof GUARD | typeof VAULT) {
  const wasm = checkedWasm([changed]).get(changed) ?? new Uint8Array();
  const sums = readWasmSums();
  const file = join(ROOT, "config", "testnet.json");
  const record = JSON.parse(readFileSync(file, "utf8")) as TestnetRecord;
  const problem = replaceProblem(record, sums, changed);
  if (problem !== null) throw new Error(problem);
  const chain = new Chain(NETWORKS.testnet);
  const deployer = deployerKey();
  const by = deployer.publicKey();
  log("deployer", by);
  if (!(await chain.accountExists(by))) await chain.friendbot(by);
  const hash = await chain.uploadWasm(deployer, wasm);
  if (hash !== sums[changed]) throw new Error(`uploaded ${changed} has hash ${hash}`);
  return { chain, deployer, by, file, record, hash };
}

async function replaceVault(): Promise<void> {
  const { chain, deployer, by, file, record, hash } = await uploadChanged(VAULT);
  log("vault wasm", hash);
  const wasm = { ...record.wasm, [VAULT]: hash };
  const factory = await deployFactory(chain, deployer, { ...record, wasm });
  log("factory", factory);
  const next = { at: new Date().toISOString(), by, factory, vaultWasm: hash };
  writeFileSync(file, JSON.stringify(withNewVault(record, next), null, 2) + "\n");
  log("wrote", "config/testnet.json; its registry entries still name the old ones");
}

async function replaceGuard(): Promise<void> {
  const { chain, deployer, by, file, record, hash: swapGuardWasm } = await uploadChanged(GUARD);
  const swapGuard = await chain.deploy(deployer, swapGuardWasm, []);
  log("swap guard", `${swapGuard} ${swapGuardWasm}`);
  const contracts = { ...record.contracts, swapGuard };
  const factory = await deployFactory(chain, deployer, { ...record, contracts });
  log("factory", factory);
  const next = { at: new Date().toISOString(), by, factory, swapGuard, swapGuardWasm };
  writeFileSync(file, JSON.stringify(withNewGuard(record, next), null, 2) + "\n");
  log("wrote", "config/testnet.json; its registry entries still name the old two");
}

async function deployTestnet(): Promise<void> {
  const wasm = checkedWasm(TESTNET_WASM);
  const sums = readWasmSums();
  // Top-level keys this script does not write (agent, exchange, registry,
  // ...) are kept from the existing file and its own keys are replaced. The
  // file is parsed before anything is deployed, so a malformed file stops
  // the script before it spends anything, not after. Kept keys are not
  // rewritten: after a redeploy, entries that name the old contracts (for
  // example `registry.contracts`) must be updated by their own scripts.
  const file = join(ROOT, "config", "testnet.json");
  const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as object) : {};
  const chain = new Chain(NETWORKS.testnet);
  const deployer = deployerKey();
  const me = deployer.publicKey();
  log("deployer", me);
  if (!(await chain.accountExists(me))) {
    await chain.friendbot(me);
    log("friendbot", "funded the deployer");
  }

  // 1. Wasm and shared contracts.
  const hashes: Record<string, string> = {};
  for (const name of TESTNET_WASM) {
    const hash = await chain.uploadWasm(deployer, wasm.get(name) ?? new Uint8Array());
    if (hash !== sums[name])
      throw new Error(`uploaded ${name} has hash ${hash}, not ${sums[name] ?? "?"}`);
    hashes[name] = hash;
    log("uploaded", `${name} ${hash}`);
  }
  const h = (name: string): string => {
    const v = hashes[name];
    if (v === undefined) throw new Error(`no hash for ${name}`);
    return v;
  };
  const mldsaVerifier = await chain.deploy(deployer, h("bondfire_verifier_ml_dsa_65"), []);
  const lmsVerifier = await chain.deploy(deployer, h("bondfire_verifier_lms"), []);
  const swapGuard = await chain.deploy(deployer, h("bondfire_swap_guard"), []);
  const spendingLimit = await chain.deploy(
    deployer,
    h("multisig_spending_limit_policy_example"),
    [],
  );
  log("contracts", JSON.stringify({ mldsaVerifier, lmsVerifier, swapGuard, spendingLimit }));

  // 2. pUSTRY.
  const pUstry = await chain.deploy(deployer, h("bondfire_practice_token"), [
    str("Practice USTRY (testnet stand-in)"),
    str("pUSTRY"),
    i128(PUSTRY_SUPPLY),
    addr(me),
  ]);
  log("pUSTRY", pUstry);

  // 3. Testnet USDC and AQUA from the testnet DEX.
  const usdc = new Asset("USDC", TESTNET_USDC_ISSUER);
  const aqua = new Asset("AQUA", TESTNET_AQUA_ISSUER);
  const quote = await chain.horizon.strictSendPaths(Asset.native(), "1000", [usdc]).call();
  const best = quote.records[0];
  if (best === undefined) throw new Error("no XLM -> USDC path on the testnet DEX");
  // Integers only: XLM for USDC_TARGET at the quoted rate plus 2%, and at least 98% of it back.
  const usdcPerThousandXlm = toUnits(best.destination_amount);
  const xlmNeeded = ceilDiv(USDC_TARGET * UNIT * 1000n * 102n, usdcPerThousandXlm * 100n);
  const minUsdc = toDecimal(percentOf(USDC_TARGET * UNIT, 98n));
  const dexHash = await classic(chain, deployer, [
    Operation.changeTrust({ asset: usdc }),
    Operation.changeTrust({ asset: aqua }),
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: String(xlmNeeded),
      destination: me,
      destAsset: usdc,
      destMin: minUsdc,
      path: [],
    }),
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: "5",
      destination: me,
      destAsset: aqua,
      destMin: "2",
      path: [],
    }),
  ]);
  log("testnet DEX", `bought USDC and AQUA in ${dexHash}`);
  const usdcBalance = toUnits(
    (await chain.horizon.loadAccount(me)).balances.find(
      (b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === TESTNET_USDC_ISSUER,
    )?.balance ?? "0",
  );

  // 4. pUSTRY/USDC pool through the Aquarius router, seeded at the mainnet NAV.
  const { nav7, timestamp } = await readMainnetNav();
  log("mainnet NAV", `${toDecimal(nav7)} (RedStone, timestamp ${timestamp})`);
  const tokens = [pUstry, TESTNET_USDC_SAC].sort((a, b) =>
    Buffer.compare(Buffer.from(StrKey.decodeContract(a)), Buffer.from(StrKey.decodeContract(b))),
  );
  const init = await chain.invoke(deployer, TESTNET_AQUARIUS_ROUTER, "init_standard_pool", [
    addr(me),
    vec(tokens.map(addr)),
    u32(POOL_FEE_FRACTION),
  ]);
  if (!init.returnValue) throw new Error("init_standard_pool returned no value");
  const [poolIndex, pool] = scValToNative(init.returnValue) as [Uint8Array, string];
  log("pool", `${pool} (index ${Buffer.from(poolIndex).toString("hex")})`);
  const usdcSeed = (usdcBalance * 95n) / 100n;
  const ustrySeed = (usdcSeed * UNIT) / nav7;
  const amounts = tokens.map((t) => (t === pUstry ? ustrySeed : usdcSeed));
  await chain.invoke(deployer, TESTNET_AQUARIUS_ROUTER, "deposit", [
    addr(me),
    vec(tokens.map(addr)),
    bytes(poolIndex),
    vec(amounts.map(u128)),
    u128(0n),
  ]);
  const poolTokens = (await chain.read(pool, "get_tokens")) as string[];
  const usdcIdx = poolTokens.indexOf(TESTNET_USDC_SAC);
  const ustryIdx = poolTokens.indexOf(pUstry);
  log(
    "seeded",
    `${toDecimal(usdcSeed)} USDC and ${toDecimal(ustrySeed)} pUSTRY; usdc_idx ${usdcIdx}, ustry_idx ${ustryIdx}`,
  );

  // 5. Factory.
  const maxWeeklyLimit = MAX_WEEKLY_LIMIT.toString();
  const factory = await deployFactory(chain, deployer, {
    wasm: hashes,
    contracts: { mldsaVerifier, lmsVerifier, swapGuard, spendingLimit },
    assets: { usdc: TESTNET_USDC_SAC, ustry: pUstry },
    pool: { address: pool, usdcIdx, ustryIdx },
    maxWeeklyLimit,
  });
  log("factory", factory);

  const poolWasm = await chain.rpc.getContractWasmByContractId(pool);
  const poolWasmHash = createHash("sha256").update(poolWasm).digest("hex");

  const out = {
    network: "testnet",
    deployedAt: new Date().toISOString(),
    deployer: me,
    wasm: hashes,
    contracts: { factory, mldsaVerifier, lmsVerifier, swapGuard, spendingLimit },
    assets: {
      usdc: TESTNET_USDC_SAC,
      usdcIssuer: TESTNET_USDC_ISSUER,
      ustry: pUstry,
      ustryLabel: "pUSTRY (testnet stand-in)",
    },
    pool: {
      address: pool,
      index: Buffer.from(poolIndex).toString("hex"),
      router: TESTNET_AQUARIUS_ROUTER,
      wasmHash: poolWasmHash,
      usdcIdx,
      ustryIdx,
      feeFraction: POOL_FEE_FRACTION,
      // A display record, kept a JSON number as in the committed file; no amount is read from it.
      seededAtNav: Number(toDecimal(nav7)),
    },
    maxWeeklyLimit,
  };
  mkdirSync(join(ROOT, "config"), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...kept, ...out }, null, 2) + "\n");
  log("wrote", "config/testnet.json");
}

export type DeployCommand =
  | { network: "testnet"; replaceGuard?: true; replaceVault?: true }
  | { network: "mainnet"; options: MainnetOptions };

/** A finished record without the agent key opens no app and cannot be deployed again. */
export const NEEDS_AGENT =
  "--confirm needs --agent-public-key FILE (docs/MAINNET.md, step 2). Nothing was sent.";

export const USAGE =
  "usage: tsx scripts/deploy.ts testnet [--replace-guard | --replace-vault] | --network mainnet [--deployer G...] | --network mainnet --confirm --agent-public-key FILE; the dry run takes [--agent-public-key FILE] too, both take [--rpc URL]";

/**
 * Command line: `testnet` or `--network testnet`, with one of `--replace-guard`
 * and `--replace-vault` or neither, or `--network mainnet [...]`. Mainnet is never selected by a bare positional, and mainnet flags
 * are refused for testnet; `--confirm` without the agent key is refused.
 * Throws the usage on anything else.
 */
export function parseDeployArgs(argv: string[]): DeployCommand {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      network: { type: "string" },
      confirm: { type: "boolean", default: false },
      deployer: { type: "string" },
      "agent-public-key": { type: "string" },
      rpc: { type: "string" },
      "replace-guard": { type: "boolean", default: false },
      "replace-vault": { type: "boolean", default: false },
    },
  });
  const mainnetFlags =
    values.confirm ||
    values.deployer !== undefined ||
    values["agent-public-key"] !== undefined ||
    values.rpc !== undefined;
  const testnet =
    (values.network === "testnet" && positionals.length === 0) ||
    (values.network === undefined && positionals.length === 1 && positionals[0] === "testnet");
  const guard = values["replace-guard"];
  const vault = values["replace-vault"];
  if (testnet && !mainnetFlags && !(guard && vault)) {
    if (guard) return { network: "testnet", replaceGuard: true };
    return vault ? { network: "testnet", replaceVault: true } : { network: "testnet" };
  }
  if (values.network === "mainnet" && positionals.length === 0 && !guard && !vault) {
    if (values.confirm && !values["agent-public-key"]) throw new Error(NEEDS_AGENT);
    return {
      network: "mainnet",
      options: {
        confirm: values.confirm,
        deployer: values.deployer,
        agentPublicKeyFile: values["agent-public-key"],
        rpcUrl: values.rpc,
      },
    };
  }
  throw new Error(USAGE);
}

async function main(argv: string[]): Promise<void> {
  const command = parseDeployArgs(argv);
  if (command.network === "testnet") {
    if (command.replaceGuard === true) return replaceGuard();
    return command.replaceVault === true ? replaceVault() : deployTestnet();
  }
  return deployMainnet(command.options);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    process.stderr.write(`deploy failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
