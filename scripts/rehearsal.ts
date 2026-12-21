/**
 * Rehearsal of the mainnet paths on testnet, against the code the mainnet
 * pool runs:
 *
 *   npx tsx scripts/rehearsal.ts <setup|deploy|camp|take-out|issuer|exit|keeper|return> --dir <directory>
 *
 * - `setup`: a throwaway issuer makes a classic bond token `RHRSL` with the
 *   flags of the USTRY issuer (revocable, clawback enabled) and its asset
 *   contract; an instance of the mainnet Aquarius pool wasm (its hash is
 *   pinned in config/mainnet-inputs.json and the same code is uploaded on
 *   testnet) is created for RHRSL/USDC and seeded at the USTRY NAV with
 *   Circle testnet USDC from the testnet DEX.
 * - `deploy`: the steps of the mainnet deploy (`deploy-steps.ts`). With
 *   `--fresh-code` every wasm gets a random custom section first, so the
 *   uploads are new to the network and really sent. Stop it at any point
 *   and run it again: it resumes.
 * - `camp`, `take-out`, `issuer`: the entry wallet and the keeper with their
 *   mainnet configuration, only the network connection being testnet's.
 * - `exit`: a camp for `npm run exit --record`. `keeper`: one keeper run over
 *   the rehearsal's factory. `return`: the deployer's leftover XLM goes back.
 *
 * Testnet only: the network is a constant and the passphrase is checked.
 * RHRSL is not USTRY and has no value. The throwaway keys stay in `--dir`,
 * which must be outside the repository.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  Account,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRevocableFlag,
  Keypair,
  Networks,
  Operation,
  StrKey,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

import {
  Chain,
  EntryWallet,
  MemoryEntryStore,
  NETWORKS,
  SimulationError,
  UNIT,
  addr,
  bytes,
  calls,
  campSalt,
  deployCamp,
  entryKeypair,
  fromHex,
  fundingMinimum,
  i128,
  keypairSigner,
  mlDsaFromSeed,
  mlDsaKeyHash,
  mlDsaSigData,
  ownerLms,
  ownerMlDsa,
  percentOf,
  readMainnetNav,
  seedToWords,
  toDecimal,
  toHex,
  toUnits,
  u128,
  u32,
  vec,
  type Network,
} from "../packages/core/src/index.ts";
import { loadConfig, referenceFor } from "../packages/keeper/src/config.ts";
import { PERIOD } from "../packages/keeper/src/constants.ts";
import { LocalAccountFeePayer } from "../packages/keeper/src/fee-payer/index.ts";
import { runKeeper, submitBuy, type CampOutcome } from "../packages/keeper/src/keeper.ts";
import { DecisionLog } from "../packages/keeper/src/log.ts";
import { runDeploySteps, stepBounds, xlm, type DeployRecord } from "./deploy-steps.ts";
import { loadMainnetInputs } from "./mainnet-check.ts";
import { MAINNET_WASM, simulateFee, type CostLine } from "./mainnet-estimate.ts";
import { parseReturnArgs, returnXlm } from "./return-xlm.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const TESTNET_USDC = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};
/** Aquarius' testnet router and what it hands to the pools it creates (its instance storage). */
const AQUARIUS = {
  router: "CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD",
  configStorage: "CDD3G6M2JSJLXBYLY4N6WLWVU2LB5UGPSKFO5ZV4M6BMYQY555Q6FA46",
  rewardToken: "CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE",
  boostToken: "CCQZWA6GDCNLEMNUYTCMYGIXLX3ECAXW7RICSUZWWXM5AMDWAANC4SZK",
  boostFeed: "CBR735I4X5I4FDRALUX5W2A6HR2MOOYOLG4WWKRNOBJ2WWYVVOUSF3AD",
  shareTokenWasm: "72eb5d52c532e78ccc6c8a7f8523c458e03764074717172f69c2539e754ce624",
} as const;
const BOND_CODE = "RHRSL";
const MAX_WEEKLY_LIMIT = 100n * UNIT;
/** The pass of the rehearsal: below the camp cap, so some USDC stays in the camp. */
const WEEKLY = 20n * UNIT;

const chain = new Chain(NETWORKS.testnet);
const usdcAsset = new Asset(TESTNET_USDC.code, TESTNET_USDC.issuer);
const out = (line: string) => process.stdout.write(`${line}\n`);

/** The throwaway state of one rehearsal, in `--dir`. */
class Rehearsal {
  private readonly file: string;
  private readonly state: { secrets: Record<string, string>; pool?: string };

  constructor(readonly dir: string) {
    mkdirSync(join(dir, "config"), { recursive: true, mode: 0o700 });
    const root = realpathSync(new URL("..", import.meta.url).pathname);
    if (`${realpathSync(dir)}/`.startsWith(`${root}/`)) {
      throw new Error("--dir must be outside the repository: it holds the throwaway keys");
    }
    this.file = join(dir, "state.json");
    this.state = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as Rehearsal["state"])
      : { secrets: {} };
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.state, null, 2) + "\n", { mode: 0o600 });
  }

  /** A named 32-byte secret, made on first use. */
  secret(name: string): Uint8Array {
    const known = this.state.secrets[name];
    if (known !== undefined) return fromHex(known);
    const made = randomBytes(32);
    this.state.secrets[name] = toHex(made);
    this.save();
    return made;
  }

  /** A named testnet account, funded by friendbot on first use. */
  async account(name: string): Promise<Keypair> {
    const kp = Keypair.fromRawEd25519Seed(this.secret(`account ${name}`));
    if (!(await chain.accountExists(kp.publicKey()))) {
      await chain.friendbot(kp.publicKey());
      out(`account  ${name} ${kp.publicKey()}`);
    }
    return kp;
  }

  get pool(): string {
    if (this.state.pool === undefined) throw new Error("run setup first");
    return this.state.pool;
  }

  set pool(id: string) {
    this.state.pool = id;
    this.save();
  }

  get poolKnown(): boolean {
    return this.state.pool !== undefined;
  }

  /** Prints a landed transaction with what it was charged, and keeps it in `log.jsonl`. */
  async landed(step: string, hash: string): Promise<void> {
    const tx = await chain.horizon.transactions().transaction(hash).call();
    const charged = BigInt(tx.fee_charged);
    out(`${step.padEnd(44)} ${toDecimal(charged)} XLM  ${hash}`);
    writeFileSync(
      join(this.dir, "log.jsonl"),
      JSON.stringify({ step, hash, charged: charged.toString() }) + "\n",
      { flag: "a" },
    );
  }
}

async function classic(source: Keypair, ops: xdr.Operation[]): Promise<string> {
  const a = await chain.horizon.loadAccount(source.publicKey());
  const b = await chain.builder(new Account(a.accountId(), a.sequenceNumber()), "classic");
  for (const op of ops) b.addOperation(op);
  const tx = b.build();
  tx.sign(source);
  return (await chain.horizon.submitTransaction(tx)).hash;
}

const read = <T>(contract: string, method: string, args: xdr.ScVal[] = []) =>
  chain.read(contract, method, args) as Promise<T>;

/** The bond asset of this rehearsal and its asset contract. */
async function bondOf(r: Rehearsal): Promise<{ issuer: Keypair; asset: Asset; sac: string }> {
  const issuer = await r.account("issuer");
  const asset = new Asset(BOND_CODE, issuer.publicKey());
  return { issuer, asset, sac: asset.contractId(chain.network.passphrase) };
}

const byContractId = (a: string, b: string) =>
  Buffer.compare(StrKey.decodeContract(a), StrKey.decodeContract(b));

async function poolIndices(pool: string, usdc: string) {
  const usdcIdx = (await read<string[]>(pool, "get_tokens")).indexOf(usdc);
  return { usdcIdx, ustryIdx: 1 - usdcIdx };
}

/** USDC per bond at the pool's reserves, 7 decimals. */
async function spotPrice(pool: string, usdc: string): Promise<bigint> {
  const { usdcIdx, ustryIdx } = await poolIndices(pool, usdc);
  const reserves = await read<bigint[]>(pool, "get_reserves");
  return ((reserves[usdcIdx] ?? 0n) * UNIT) / (reserves[ustryIdx] ?? 1n);
}

async function setup(r: Rehearsal): Promise<void> {
  const { issuer, asset, sac } = await bondOf(r);
  const bank = await r.account("bank");
  const helper = await r.account("helper");
  const usdcSac = usdcAsset.contractId(chain.network.passphrase);
  if (r.poolKnown) {
    out(`pool ${r.pool} exists`);
    return;
  }

  // 1. The bond token, with the USTRY issuer's flags, and its asset contract.
  const setFlags: number = AuthRevocableFlag | AuthClawbackEnabledFlag;
  await r.landed(
    "issuer: revocable + clawback flags",
    await classic(issuer, [Operation.setOptions({ setFlags })]),
  );
  const deployed = await chain.submitSoroban(
    issuer,
    Operation.createStellarAssetContract({ asset }),
  );
  await r.landed(`asset contract of ${BOND_CODE}`, deployed.hash);

  // 2. Circle testnet USDC from the testnet DEX, and bonds from the issuer.
  for (const [who, name] of [
    [bank, "bank"],
    [helper, "helper"],
  ] as const) {
    const hash = await classic(who, [
      Operation.changeTrust({ asset: usdcAsset }),
      Operation.changeTrust({ asset }),
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: "9000",
        destination: bank.publicKey(),
        destAsset: usdcAsset,
        destMin: "10000",
        path: [],
      }),
    ]).catch((error: unknown) => {
      throw new Error(`${name} could not buy USDC`, { cause: error });
    });
    await r.landed(`${name} buys testnet USDC`, hash);
  }
  await classic(issuer, [
    Operation.payment({ destination: bank.publicKey(), asset, amount: "100000" }),
  ]);

  // 3. A pool from the mainnet pool's code, set up as the Aquarius router does.
  const wasmHash = loadMainnetInputs().pool.wasmHash;
  const pool = await chain.deploy(bank, wasmHash, []);
  const me = addr(bank.publicKey());
  const plane = await read<string>(AQUARIUS.router, "get_plane");
  const init = await chain.invoke(bank, pool, "initialize_all", [
    me,
    vec([me, me, me, me, vec([me]), me]),
    addr(AQUARIUS.router),
    bytes(fromHex(AQUARIUS.shareTokenWasm)),
    vec([sac, usdcSac].sort(byContractId).map(addr)),
    vec([u32(loadMainnetInputs().pool.feeFraction), u32(5000)]),
    vec([AQUARIUS.rewardToken, AQUARIUS.boostToken, AQUARIUS.boostFeed].map(addr)),
    addr(plane),
    addr(AQUARIUS.configStorage),
  ]);
  await r.landed("pool from the mainnet wasm: initialize_all", init.hash);

  // 4. Liquidity at the USTRY NAV of the mainnet feed.
  const { nav7 } = await readMainnetNav();
  const usdc = percentOf(await read<bigint>(usdcSac, "balance", [me]), 90n);
  const bonds = (usdc * UNIT) / nav7;
  const { usdcIdx } = await poolIndices(pool, usdcSac);
  const amounts = usdcIdx === 0 ? [usdc, bonds] : [bonds, usdc];
  const seeded = await chain.invoke(bank, pool, "deposit", [me, vec(amounts.map(u128)), u128(0n)]);
  await r.landed("pool seeded at the NAV", seeded.hash);
  r.pool = pool;
  const live = createHash("sha256").update(await chain.rpc.getContractWasmByContractId(pool));
  out(`pool ${pool} runs ${live.digest("hex")}; ${BOND_CODE}:${issuer.publicKey()} ${sac}`);
}

/** `wasm` with a random custom section: the same contract with a new hash. */
function freshCode(wasm: Uint8Array, salt: Uint8Array): Uint8Array {
  const name = new TextEncoder().encode("rehearsal");
  const body = [name.length, ...name, ...salt];
  return Uint8Array.from([...wasm, 0, body.length, ...body]);
}

/** The deployment record of this rehearsal, under `config/` of `--dir`. */
const recordFile = (r: Rehearsal, fresh: boolean) =>
  join(r.dir, "config", fresh ? "fresh-code.json" : "mainnet.json");

async function deploy(r: Rehearsal, fresh: boolean): Promise<void> {
  const key = await r.account(fresh ? "deployer of fresh code" : "deployer");
  const wasm = checkedWasm(MAINNET_WASM);
  const sums = readWasmSums();
  if (fresh) {
    for (const [name, code] of wasm) {
      const changed = freshCode(code, r.secret(`code ${name}`));
      wasm.set(name, changed);
      sums[name] = createHash("sha256").update(changed).digest("hex");
    }
  }
  const { asset, sac: ustry } = await bondOf(r);
  const usdc = usdcAsset.contractId(chain.network.passphrase);
  const { usdcIdx, ustryIdx } = await poolIndices(r.pool, usdc);
  const { pool, navFeed } = loadMainnetInputs();

  const lines: CostLine[] = [];
  for (const name of MAINNET_WASM) {
    const op = Operation.uploadContractWasm({ wasm: wasm.get(name) ?? new Uint8Array() });
    const stroops = await simulateFee(chain, key.publicKey(), op);
    lines.push({ step: `upload ${name}`, stroops, kind: "bound", method: "", payer: "deployer" });
    out(`estimate ${xlm(BigInt(stroops)).padStart(16)}  upload ${name}`);
  }

  const file = recordFile(r, fresh);
  // The real record names mainnet; the keeper's loader checks that name.
  const record: DeployRecord = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as DeployRecord)
    : {
        network: "mainnet",
        status: "partial",
        deployedAt: new Date().toISOString(),
        deployer: key.publicKey(),
        wasm: {},
        contracts: {},
        transactions: {},
      };
  const save = () => {
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  };
  const inclusionFee = Number(await chain.inclusionFee());
  const steps = {
    ...{ chain, key, wasm, sums, inclusionFee, record, save, out },
    inputs: { pool: r.pool, usdc, ustry, usdcIdx, ustryIdx, maxWeeklyLimit: MAX_WEEKLY_LIMIT },
  };
  const before = await xlmOf(key.publicKey());
  if (fresh && Object.keys(record.wasm).length === 0) {
    // The fee rail: with estimates at half the real fee the first step must be refused.
    const half = lines.map((l) => ({ ...l, stroops: Math.floor(l.stroops / 2) }));
    const refused = await runDeploySteps({ ...steps, boundOf: stepBounds(half, inclusionFee) })
      .then(() => null)
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if (refused === null) throw new Error("a fee twice its estimate was not refused");
    out(`refused as it must be: ${refused}`);
  }
  await runDeploySteps({ ...steps, boundOf: stepBounds(lines, inclusionFee) });
  record.status = "complete";
  const agent = mlDsaFromSeed(r.secret("agent")).publicKey;
  Object.assign(record, {
    assets: {
      usdc,
      usdcIssuer: TESTNET_USDC.issuer,
      ustry,
      ustryIssuer: asset.issuer,
      ustryCode: BOND_CODE,
      ustryLabel: `${BOND_CODE} (testnet rehearsal bond, not USTRY)`,
    },
    pool: {
      ...{ address: r.pool, router: AQUARIUS.router, wasmHash: pool.wasmHash },
      ...{ usdcIdx, ustryIdx, feeFraction: pool.feeFraction },
    },
    navFeed,
    maxWeeklyLimit: MAX_WEEKLY_LIMIT.toString(),
    agent: { publicKey: toHex(agent), keyHash: toHex(mlDsaKeyHash(agent)) },
  });
  save();
  if (!fresh) {
    // The same record under its true network name, for `npm run exit --record` and a web build.
    writeFileSync(
      join(r.dir, "rehearsal.json"),
      JSON.stringify({ ...record, network: "testnet" }, null, 2) + "\n",
    );
  }
  out(`spent ${xlm(before - (await xlmOf(key.publicKey())))} in this run; wrote ${file}`);
}

async function xlmOf(account: string): Promise<bigint> {
  const a = await chain.horizon.loadAccount(account);
  return toUnits(a.balances.find((b) => b.asset_type === "native")?.balance ?? "0");
}

interface Camp {
  wallet: EntryWallet;
  camp: string;
  entry: Keypair;
}

/** The entry wallet of a throwaway seed with the network's mainnet configuration, over testnet. */
async function campOf(r: Rehearsal, name: string, network: Network = "mainnet"): Promise<Camp> {
  const record = JSON.parse(readFileSync(recordFile(r, false), "utf8")) as DeployRecord & {
    assets: { usdc: string; ustry: string };
    pool: { address: string; usdcIdx: number; ustryIdx: number };
  };
  const id = (label: keyof DeployRecord["contracts"]) => record.contracts[label] ?? "";
  const seed = r.secret(`camp ${name}`);
  const keys = { mldsa: ownerMlDsa(seed, network), lms: ownerLms(seed, network) };
  const entry = entryKeypair(seed, network);
  const config = {
    ...{
      factory: id("factory"),
      mldsaVerifier: id("mldsaVerifier"),
      lmsVerifier: id("lmsVerifier"),
    },
    ...{ pool: record.pool.address, usdc: record.assets.usdc, ustry: record.assets.ustry },
    ...{ usdcIdx: record.pool.usdcIdx, ustryIdx: record.pool.ustryIdx },
  };
  const salt = campSalt(seed, network);
  const wallet = new EntryWallet(
    chain,
    {
      network,
      camp: config,
      usdc: TESTNET_USDC,
      ustry: { code: BOND_CODE, issuer: (await bondOf(r)).issuer.publicKey() },
    },
    keypairSigner(entry),
    {
      ...{ entry: entry.publicKey(), salt },
      ...{ mldsaPublicKey: keys.mldsa.publicKey, lmsPublicKey: keys.lms.publicKey() },
    },
    (digest, leaf) =>
      Promise.resolve({
        mldsa: mlDsaSigData(keys.mldsa, digest),
        lms: keys.lms.sign(leaf, digest),
      }),
    new MemoryEntryStore(),
  );
  const camp = await wallet.predictedCamp();
  if (await wallet.isOwnCamp(camp)) return { wallet, camp, entry };

  // The onboarding of the app: fund with exactly N, trustlines, deploy, pass.
  const minimum = fundingMinimum(network);
  const from = await r.account("exchange");
  out(`\n== ${name}: entry ${entry.publicKey()}, funded with ${xlm(minimum)} ==`);
  await classic(from, [
    Operation.createAccount({
      destination: entry.publicKey(),
      startingBalance: toDecimal(minimum),
    }),
  ]);
  await r.landed("trustlines (USDC and the bond)", (await wallet.addTrustlines()) ?? "");
  const deployed = await deployCamp(chain, entry, config.factory, keys, salt);
  await r.landed(`deploy camp ${camp}`, deployed.result.hash);
  await grant(r, { wallet, camp, entry });
  out(`left of N after the first pass: ${xlm(await xlmOf(entry.publicKey()))}`);

  // A deposit above the cap: converted only up to it, then swept.
  await classic(from, [
    Operation.payment({ destination: entry.publicKey(), asset: Asset.native(), amount: "20" }),
  ]);
  const swept = await wallet.convertAndSweep(camp);
  if (swept.convert === null || swept.sweep === null)
    throw new Error(`not swept: ${String(swept.skipped)}`);
  await r.landed("convert XLM to USDC", swept.convert);
  await r.landed("sweep USDC into the camp", swept.sweep);
  return { wallet, camp, entry };
}

/** The keeper's pass, as the app signs it: a ceiling 3% over the pool's price. */
async function grant(r: Rehearsal, c: Camp): Promise<void> {
  const { pool, usdc } = c.wallet.config.camp;
  const ceiling = percentOf(await spotPrice(pool, usdc), 103n);
  const until = (await chain.rpc.getLatestLedger()).sequence + 4 * PERIOD;
  const hash = mlDsaKeyHash(mlDsaFromSeed(r.secret("agent")).publicKey);
  const done = await c.wallet.ownerCall(
    c.camp,
    calls.grantKeeper(c.camp, hash, WEEKLY, ceiling, until),
  );
  await r.landed("grant the keeper's pass", done.result.hash);
}

/** One run of the keeper with its mainnet configuration and the real NAV feed. */
async function runOverCamps(r: Rehearsal, only?: string[]): Promise<CampOutcome[]> {
  return runKeeper({
    chain,
    cfg: loadConfig("mainnet", pathToFileURL(`${r.dir}/`)),
    agent: mlDsaFromSeed(r.secret("agent")),
    feePayer: new LocalAccountFeePayer(await r.account("fee payer")),
    anthropic: null,
    model: "none",
    log: new DecisionLog(join(r.dir, "decisions"), "mainnet"),
    reference: referenceFor("mainnet", new Chain(NETWORKS.mainnet)),
    modelCallsLeft: 0,
    buysPerRun: 5,
    ...(only === undefined ? {} : { only }),
    alert: (event, detail) => {
      out(`keeper alert ${event} ${JSON.stringify(detail)}`);
    },
  });
}

/** {@link runOverCamps} for one camp, in words. */
async function keeperRun(r: Rehearsal, camp: string): Promise<string> {
  const [outcome] = await runOverCamps(r, [camp]);
  if (outcome === undefined) return "nothing";
  if (outcome.result !== "bought") {
    return outcome.result === "skipped" ? `skipped: ${outcome.reason}` : outcome.result;
  }
  const spent = toDecimal(outcome.record.record.amount);
  await r.landed(`keeper buys ${spent} USDC of bonds`, outcome.hash);
  return "bought";
}

/** Every camp of the rehearsal's factory, also those made in a web build of its record. */
async function keeperStage(r: Rehearsal): Promise<void> {
  for (const o of await runOverCamps(r)) {
    out(
      `${o.camp} ${o.result} ${o.result === "skipped" ? o.reason : ""}${o.result === "bought" ? o.hash : ""}`,
    );
  }
}

/** The pool's price moved by the bank buying (or selling) bonds. */
async function trade(r: Rehearsal, c: Camp, side: "buy" | "sell", amount: bigint): Promise<bigint> {
  const { pool, usdcIdx, ustryIdx } = c.wallet.config.camp;
  const bank = await r.account("bank");
  const [from, to] = side === "buy" ? [usdcIdx, ustryIdx] : [ustryIdx, usdcIdx];
  const args = [addr(bank.publicKey()), u32(from), u32(to), u128(amount), u128(0n)];
  const { returnValue } = await chain.invoke(bank, pool, "swap", args);
  return returnValue === null ? 0n : (scValToNative(returnValue) as bigint);
}

async function show(c: Camp): Promise<string> {
  const { usdc, ustry } = c.wallet.config.camp;
  const held = async (token: string) =>
    toDecimal(await read<bigint>(token, "balance", [addr(c.camp)]));
  return `camp holds ${await held(ustry)} ${BOND_CODE}, ${await held(usdc)} USDC`;
}

/** What `task` was refused with; throws when it was not refused. */
async function refused(what: string, task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch (error) {
    const line =
      error instanceof SimulationError
        ? `contract error ${String(error.contractCode)} (${error.message})`
        : error instanceof Error
          ? error.message
          : String(error);
    out(`refused  ${what}: ${line}`);
    return;
  }
  throw new Error(`${what} was not refused`);
}

/** Camp, sweep, price refusal, buy, revoked pass, a second pass. */
async function campStage(r: Rehearsal): Promise<void> {
  const c = await campOf(r, "camp");
  const bought = await trade(r, c, "buy", 900n * UNIT);
  try {
    out(`keeper   ${await keeperRun(r, c.camp)} (price above the pass)`);
    const agent = mlDsaFromSeed(r.secret("agent"));
    const pass = await read<{ buy_rule: number; pay_rule: number; max_price: bigint }>(
      c.camp,
      "keeper",
    );
    const feePayer = new LocalAccountFeePayer(await r.account("fee payer"));
    const buyer = { chain, feePayer, config: c.wallet.config.camp, agent };
    await refused("a buy above the pass's price, sent without the keeper's own check", () =>
      submitBuy(buyer, c.camp, { ...pass, max_price: 10n * UNIT }, 2n * UNIT),
    );
  } finally {
    await trade(r, c, "sell", bought);
  }
  out(`keeper   ${await keeperRun(r, c.camp)} (price back); ${await show(c)}`);
  await revoke(r, c);
  out(`keeper   ${await keeperRun(r, c.camp)} (pass revoked)`);
  await grant(r, c);
  out(`keeper   ${await keeperRun(r, c.camp)} (a second pass starts later)`);
}

async function revoke(r: Rehearsal, c: Camp): Promise<void> {
  const done = await c.wallet.ownerCall(c.camp, calls.revokeKeeper(c.camp));
  await r.landed("revoke the keeper's pass", done.result.hash);
}

/** Take out as bonds, back into the camp, as USDC, then to an exchange with a memo. */
async function takeOutStage(r: Rehearsal): Promise<void> {
  const c = await campOf(r, "camp");
  const { wallet, camp } = c;
  const bank = await r.account("bank");
  const { asset } = await bondOf(r);

  const asBonds = await wallet.takeOut(camp, await wallet.quoteTakeOut(camp, false));
  await r.landed("take out as bonds: the bonds", asBonds.bondsOut ?? "");
  if (asBonds.fuelOut !== null) await r.landed("take out as bonds: the USDC", asBonds.fuelOut);
  const back = await wallet.moveBondsToCamp(camp);
  await r.landed("bonds back into the camp", back.hash);

  // A buyer on the classic DEX just under the NAV, as on mainnet.
  const { nav7 } = await readMainnetNav();
  await classic(bank, [
    Operation.manageBuyOffer({
      selling: usdcAsset,
      buying: asset,
      buyAmount: "50",
      price: toDecimal((nav7 * 9_998n) / 10_000n),
    }),
  ]);
  const plan = await wallet.quoteTakeOut(camp, true);
  out(
    `sheet    ${toDecimal(plan.bonds)} bonds for at least ${plan.atLeast === null ? "?" : toDecimal(plan.atLeast)} USDC`,
  );
  const asUsdc = await wallet.takeOut(camp, plan);
  await r.landed("take out as USDC: the bonds", asUsdc.bondsOut ?? "");
  if (asUsdc.sale?.sold !== true)
    throw new Error(`not sold: ${JSON.stringify(asUsdc.sale, bigints)}`);
  await r.landed("take out as USDC: sold on the DEX", asUsdc.sale.hash);

  const exchange = await r.account("exchange that needs a memo");
  await classic(exchange, [Operation.manageData({ name: "config.memo_required", value: "1" })]);
  const destination = exchange.publicKey();
  await refused("a send without a memo", () =>
    wallet.sendToExchange({ destination, memo: "", noMemo: true, asXlm: true }),
  );
  const sent = await wallet.sendToExchange({
    destination,
    memo: "424242",
    noMemo: false,
    asXlm: true,
  });
  await r.landed("send to the exchange, memo 424242", sent.hash);
  out(`${await show(c)}; entry wallet keeps ${xlm(await xlmOf(c.entry.publicKey()))}`);
}

const bigints = (_key: string, value: unknown) =>
  typeof value === "bigint" ? String(value) : value;

/** The issuer freezes the camp's bonds, then the entry wallet's, then claws back. */
async function issuerStage(r: Rehearsal): Promise<void> {
  const c = await campOf(r, "issuer");
  const { wallet, camp } = c;
  const entry = c.entry.publicKey();
  const { issuer, sac } = await bondOf(r);
  const authorize = async (what: string, id: string, ok: boolean) => {
    const done = await chain.invoke(issuer, sac, "set_authorized", [
      addr(id),
      xdr.ScVal.scvBool(ok),
    ]);
    await r.landed(`issuer ${ok ? "unfreezes" : "freezes"} ${what}`, done.hash);
  };

  await authorize("the camp's bonds", camp, false);
  out(`keeper   ${await keeperRun(r, camp)} (camp frozen before its first buy)`);
  await authorize("the camp's bonds", camp, true);
  out(`keeper   ${await keeperRun(r, camp)}; ${await show(c)}`);

  await authorize("the camp's bonds", camp, false);
  out(`frozen   ${await show(c)}`);
  await refused("the frozen bonds leaving the camp", () =>
    wallet.ownerCall(camp, calls.transfer(sac, camp, entry, UNIT)),
  );
  const plan = await wallet.quoteTakeOut(camp, true);
  out(`sheet    ${toDecimal(plan.frozen.bonds)} bonds frozen, ${toDecimal(plan.fuel)} USDC leaves`);
  const done = await wallet.takeOut(camp, plan);
  await r.landed("take out while the bonds are frozen: USDC", done.fuelOut ?? "");
  out(`frozen   ${await show(c)}`);
  await refused("a take-out of only frozen bonds", () => wallet.quoteTakeOut(camp, true));
  await revoke(r, c);
  await authorize("the camp's bonds", camp, true);

  await authorize("the entry wallet's bonds", entry, false);
  await refused("bonds to a frozen entry wallet", () => wallet.quoteTakeOut(camp, false));
  await authorize("the entry wallet's bonds", entry, true);

  const claw = await chain.invoke(issuer, sac, "clawback", [addr(camp), i128(5n * UNIT)]);
  await r.landed("issuer claws back 5 bonds from the camp", claw.hash);
  out(`clawed   ${await show(c)}`);
  const rest = await wallet.takeOut(camp, await wallet.quoteTakeOut(camp, false));
  await r.landed("take out the rest", rest.bondsOut ?? "");
  out(`end      ${await show(c)}`);
}

/**
 * A camp for `npm run exit`, from words: its keys are the testnet ones, its
 * bond is the classic asset. Prints the command that takes everything out.
 */
async function exitStage(r: Rehearsal): Promise<void> {
  const c = await campOf(r, "exit", "testnet");
  out(`keeper   ${await keeperRun(r, c.camp)}; ${await show(c)}`);
  const words = join(r.dir, "exit-words.txt");
  writeFileSync(words, `${seedToWords(r.secret("camp exit")).join(" ")}\n`, { mode: 0o600 });
  const exchange = await r.account("exchange that needs a memo");
  out(
    `npm run exit -- --record ${join(r.dir, "rehearsal.json")} --words-file ${words} --to ${exchange.publicKey()} --memo 424242`,
  );
}

/** The deployer's leftover XLM goes to an account that needs a memo. */
async function returnStage(r: Rehearsal): Promise<void> {
  const key = await r.account("deployer of fresh code");
  const to = (await r.account("exchange that needs a memo")).publicKey();
  const options = parseReturnArgs(["--to", to, "--memo", "424242", "--confirm"]);
  await refused("a return without a memo", () =>
    returnXlm(chain, key, { ...options, memo: { type: "none" } }, out),
  );
  const hash = await returnXlm(chain, key, options, out);
  await r.landed("return the leftover XLM", hash ?? "");
  out(`deployer keeps ${xlm(await xlmOf(key.publicKey()))}`);
}

const COMMANDS: Record<string, (r: Rehearsal, fresh: boolean) => Promise<void>> = {
  setup,
  deploy,
  camp: campStage,
  "take-out": takeOutStage,
  issuer: issuerStage,
  exit: exitStage,
  keeper: keeperStage,
  return: returnStage,
};

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: "string" }, "fresh-code": { type: "boolean", default: false } },
  });
  const command = COMMANDS[positionals[0] ?? ""];
  if (command === undefined || positionals.length !== 1 || values.dir === undefined) {
    process.stderr.write(
      `usage: tsx scripts/rehearsal.ts <${Object.keys(COMMANDS).join("|")}> --dir <directory> [--fresh-code]\n`,
    );
    process.exit(2);
  }
  const testnet: string = Networks.TESTNET;
  if ((await chain.rpc.getNetwork()).passphrase !== testnet) throw new Error("not testnet");
  await command(new Rehearsal(values.dir), values["fresh-code"]);
}

main().catch((error: unknown) => {
  process.stderr.write(`rehearsal: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
