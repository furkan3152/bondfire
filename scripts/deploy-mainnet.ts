/**
 * The mainnet half of `scripts/deploy.ts` (see its header and
 * docs/MAINNET.md). Sends nothing unless `confirm` is set.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

import { Chain, NETWORKS, type SorobanResult } from "../packages/core/src/chain.ts";
import { toDecimal, toUnits } from "../packages/core/src/entry/units.ts";
import { fromHex, toHex } from "../packages/core/src/hex.ts";
import { addr, bytes, i128, struct, u32 } from "../packages/core/src/scval.ts";
import { checkMainnet, contractWasmHash, instanceKey } from "./mainnet-check.ts";
import {
  FALLBACK_INSTANTIATION,
  MAINNET_WASM,
  estimateMainnetCost,
  printEstimate,
} from "./mainnet-estimate.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const ROOT = realpathSync(new URL("..", import.meta.url).pathname);
const RECORD = join(ROOT, "config", "mainnet.json");
const SECRET_ENV = "BONDFIRE_MAINNET_DEPLOYER_SECRET";
const SECRET_FILE = join(homedir(), ".config", "bondfire", "mainnet-deployer.secret");
const STROOPS = 10_000_000n;
/** XLM the deployer account must keep: its minimum balance (2 x 0.5 XLM). */
const DEPLOYER_MIN_BALANCE = STROOPS;
/** The weekly-limit ceiling every camp's factory enforces (SPEC decision 12): 100 USDC. */
const MAX_WEEKLY_LIMIT = 100n * STROOPS;
/** ML-DSA-65 public key length in bytes. */
const MLDSA65_PUBLIC_KEY_BYTES = 1952;
const PAUSE_SECONDS = 10;
/** Highest inclusion fee per transaction the script offers, in stroops. */
const MAX_INCLUSION_FEE = 10_000;

export interface MainnetOptions {
  confirm: boolean;
  /** Public key to print the balance of in a dry run. */
  deployer: string | undefined;
  /** File with the hex ML-DSA-65 public key of the mainnet agent (public, not a secret). */
  agentPublicKeyFile: string | undefined;
}

/** `config/mainnet.json`, written after every transaction. */
interface MainnetRecord {
  network: "mainnet";
  status: "partial" | "complete";
  deployedAt: string;
  deployer: string;
  wasm: Record<string, string>;
  contracts: Partial<Record<ContractName, string>>;
  transactions: Record<string, string>;
  [key: string]: unknown;
}

type ContractName = "mldsaVerifier" | "lmsVerifier" | "swapGuard" | "spendingLimit" | "factory";

const SHARED: [ContractName, (typeof MAINNET_WASM)[number]][] = [
  ["mldsaVerifier", "bondfire_verifier_ml_dsa_65"],
  ["lmsVerifier", "bondfire_verifier_lms"],
  ["swapGuard", "bondfire_swap_guard"],
  ["spendingLimit", "multisig_spending_limit_policy_example"],
];

const out = (line: string) => process.stdout.write(`${line}\n`);
const xlm = (stroops: bigint) =>
  `${stroops < 0n ? `-${toDecimal(-stroops)}` : toDecimal(stroops)} XLM`;

/**
 * The mainnet deployer's key, from the environment or from the secret file
 * in the user's home. Never from the repository, never created here.
 */
export function mainnetDeployerKey(): Keypair {
  const fromEnv = process.env[SECRET_ENV];
  if (fromEnv) return Keypair.fromSecret(fromEnv.trim());
  if (!existsSync(SECRET_FILE)) {
    throw new Error(
      `no mainnet deployer key: set ${SECRET_ENV} or create ${SECRET_FILE} (mode 600)`,
    );
  }
  const real = realpathSync(SECRET_FILE);
  if (real === ROOT || real.startsWith(`${ROOT}/`)) {
    throw new Error(`${SECRET_FILE} resolves inside the repository; refusing to read it`);
  }
  if ((statSync(real).mode & 0o077) !== 0) {
    throw new Error(`${SECRET_FILE} is readable by other users; run chmod 600 on it`);
  }
  return Keypair.fromSecret(readFileSync(real, "utf8").trim());
}

/** The mainnet agent's public key and its sha256, from a hex file. */
function agentRecord(file: string): { publicKey: string; keyHash: string } {
  const hex = readFileSync(file, "utf8").trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(hex) || hex.length !== MLDSA65_PUBLIC_KEY_BYTES * 2) {
    throw new Error(
      `${file} is not a hex ML-DSA-65 public key (${MLDSA65_PUBLIC_KEY_BYTES} bytes)`,
    );
  }
  return { publicKey: hex, keyHash: createHash("sha256").update(fromHex(hex)).digest("hex") };
}

/** The account's XLM in stroops, or null when the account does not exist (Horizon 404). */
async function nativeBalance(chain: Chain, account: string): Promise<bigint | null> {
  try {
    const acc = await chain.horizon.loadAccount(account);
    const native = acc.balances.find((b) => b.asset_type === "native");
    return native ? toUnits(native.balance) : 0n;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status === 404 || (error as { name?: string }).name === "NotFoundError") return null;
    throw error;
  }
}

function readRecord(): MainnetRecord | null {
  if (!existsSync(RECORD)) return null;
  return JSON.parse(readFileSync(RECORD, "utf8")) as MainnetRecord;
}

function writeRecord(record: MainnetRecord): void {
  mkdirSync(join(ROOT, "config"), { recursive: true });
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
}

/** A transaction may cost at most this much more than its estimate line, in percent. */
export const FEE_HEADROOM_PERCENT = 25n;

/**
 * Null when `fee` (stroops, from the fresh simulation) is within
 * {@link FEE_HEADROOM_PERCENT} of `estimate` (the step's line of the printed
 * estimate, plus the inclusion fee above the 100 stroops it counts), or at
 * most `floor`; otherwise why the step is refused.
 *
 * Uploads have no floor: their lines are mainnet simulations. An
 * instantiation's line is a testnet simulation scaled to mainnet, so a real
 * mainnet fee may differ more; its floor is {@link FALLBACK_INSTANTIATION}
 * (0.5 XLM), the bound the estimate uses when testnet cannot be read. A
 * refused instantiation would stop the deploy after the uploads are paid,
 * and a rerun at the same step, so only a fee above both is refused.
 */
export function feeRefusal(step: string, fee: bigint, estimate: bigint, floor = 0n): string | null {
  if (fee * 100n <= estimate * (100n + FEE_HEADROOM_PERCENT) || fee <= floor) return null;
  const limit = floor > 0n ? ` and above ${xlm(floor)}` : "";
  return `${step}: the fee is ${xlm(fee)}, more than ${FEE_HEADROOM_PERCENT}% above its estimate of ${xlm(estimate)}${limit}; nothing was signed. Run the dry run again and compare.`;
}

/**
 * One Soroban operation as the core pipeline sends it (simulate, add the
 * instruction margin, sign, send, wait), but with an inclusion fee that
 * follows the network's recent fees instead of the 100-stroop base fee.
 * Refused before signing when the fee is far above the step's estimate
 * ({@link feeRefusal}).
 */
async function submit(
  chain: Chain,
  key: Keypair,
  op: xdr.Operation,
  inclusionFee: number,
  bound: { step: string; stroops: bigint; floor: bigint } | null,
): Promise<SorobanResult> {
  const account = await chain.rpc.getAccount(key.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: String(inclusionFee),
    networkPassphrase: chain.network.passphrase,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await chain.prepare(tx);
  if (bound !== null) {
    const refusal = feeRefusal(bound.step, BigInt(prepared.fee), bound.stroops, bound.floor);
    if (refusal !== null) throw new Error(refusal);
  }
  prepared.sign(key);
  return chain.send(prepared);
}

/** The address `createCustomContract` gives a contract deployed by `deployer` with `salt`. */
export function contractAddress(passphrase: string, deployer: string, salt: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(deployer).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

/** True when `hash` is uploaded and live on mainnet. */
async function codeIsLive(chain: Chain, hash: string): Promise<boolean> {
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(fromHex(hash)) }),
  );
  const [entry] = (await chain.rpc.getLedgerEntries(key)).entries;
  if (entry?.liveUntilLedgerSeq === undefined) return false;
  return entry.liveUntilLedgerSeq > (await chain.rpc.getLatestLedger()).sequence;
}

/**
 * Throws unless the factory deploys `vaultHash` and its `config()` equals
 * `want`, field by field.
 */
export async function verifyFactory(
  chain: Chain,
  factory: string,
  vaultHash: string,
  want: Record<string, string | number | bigint>,
): Promise<void> {
  const vault = toHex((await chain.read(factory, "vault_wasm_hash")) as Uint8Array);
  if (vault !== vaultHash) {
    throw new Error(`factory ${factory} deploys vault wasm ${vault}, expected ${vaultHash}`);
  }
  const config = (await chain.read(factory, "config")) as Record<string, unknown>;
  // Integers compare by value whether they come back as number (u32) or bigint (i128).
  const norm = (v: unknown) =>
    typeof v === "bigint" || typeof v === "number" ? `int ${v.toString()}` : v;
  for (const field of new Set([...Object.keys(config), ...Object.keys(want)])) {
    const have = config[field];
    const expected = want[field];
    if (expected === undefined || norm(have) !== norm(expected)) {
      throw new Error(
        `factory ${factory} config ${field} is ${String(have)}, expected ${String(expected)}`,
      );
    }
  }
}

export async function deployMainnet(opts: MainnetOptions): Promise<void> {
  if (opts.deployer !== undefined && !StrKey.isValidEd25519PublicKey(opts.deployer)) {
    throw new Error("--deployer is not a G address");
  }
  const previous = readRecord();
  if (previous?.status === "complete") {
    throw new Error(
      "config/mainnet.json records a complete mainnet deployment; refusing to deploy again",
    );
  }
  const wasm = checkedWasm(MAINNET_WASM);
  const sums = readWasmSums();
  out("wasm: every file matches wasm/SHA256SUMS");

  out("\n== read-only check of the pinned mainnet inputs ==");
  const checked = await checkMainnet(
    (line) => out(`ok  ${line}`),
    (line) => out(`warn ${line}`),
  );
  const { inputs } = checked;
  if (BigInt(inputs.maxWeeklyLimit) !== MAX_WEEKLY_LIMIT) {
    throw new Error(`config/mainnet-inputs.json maxWeeklyLimit differs from ${MAX_WEEKLY_LIMIT}`);
  }
  const agent = opts.agentPublicKeyFile === undefined ? null : agentRecord(opts.agentPublicKeyFile);

  // The secret is read only for a real deployment.
  const key = opts.confirm ? mainnetDeployerKey() : null;
  if (key !== null && opts.deployer !== undefined && opts.deployer !== key.publicKey()) {
    throw new Error(
      `--deployer ${opts.deployer} is not the account of the mainnet deployer key (${key.publicKey()})`,
    );
  }
  const deployer = key?.publicKey() ?? opts.deployer ?? null;
  if (previous !== null && deployer !== null && previous.deployer !== deployer) {
    throw new Error(`config/mainnet.json was started by ${previous.deployer}, not ${deployer}`);
  }
  const testnetDeployer = (
    JSON.parse(readFileSync(join(ROOT, "config", "testnet.json"), "utf8")) as { deployer?: string }
  ).deployer;
  if (deployer !== null && deployer === testnetDeployer) {
    throw new Error("the mainnet deployer must not be the testnet deployer key");
  }

  out("\n== cost estimate (read-only simulations) ==");
  const estimate = await estimateMainnetCost(deployer ?? undefined);
  printEstimate(estimate, out);
  const deploymentBound =
    estimate.lines
      .filter((l) => l.payer === "deployer")
      .reduce((a, l) => a + BigInt(l.stroops), 0n) + DEPLOYER_MIN_BALANCE;

  const mainnet = new Chain(NETWORKS.mainnet);
  const inclusionFee = Math.min(
    Math.max(Number(BASE_FEE), Number(estimate.inclusionFeeP90)),
    MAX_INCLUSION_FEE,
  );
  const deployerTxs = estimate.lines.filter((l) => l.payer === "deployer").length;
  const needed = deploymentBound + BigInt(deployerTxs) * BigInt(inclusionFee - Number(BASE_FEE));
  const balance = deployer === null ? null : await nativeBalance(mainnet, deployer);
  out("\n== plan ==");
  out(`network     mainnet (${mainnet.network.rpcUrl}, ${mainnet.network.horizonUrl})`);
  out(`deployer    ${deployer ?? "(not given; pass --deployer G... to print its balance)"}`);
  out(
    `balance     ${deployer === null ? "(no deployer given)" : balance === null ? "account not found" : xlm(balance)}`,
  );
  out(
    `needed      ${xlm(needed)} (deployment upper bound + ${xlm(DEPLOYER_MIN_BALANCE)} minimum balance)`,
  );
  out(
    `inclusion   ${inclusionFee} stroops per transaction (mainnet p90, at most ${MAX_INCLUSION_FEE})`,
  );
  if (previous !== null) out(`resuming    config/mainnet.json (status partial)`);
  out("steps:");
  for (const name of MAINNET_WASM) {
    const done = previous?.wasm[name] === sums[name] ? " (recorded, checked on chain)" : "";
    out(`  upload ${name} ${sums[name] ?? "?"}${done}`);
  }
  for (const [label, name] of SHARED) {
    out(
      `  deploy ${label} from ${name}${previous?.contracts[label] ? " (recorded, checked on chain)" : ""}`,
    );
  }
  out(`  deploy factory: vault wasm ${sums["bondfire_vault"] ?? "?"}`);
  out(
    `    pool ${inputs.pool.address} (usdc_idx ${checked.usdcIdx}, ustry_idx ${checked.ustryIdx})`,
  );
  out(
    `    usdc ${inputs.usdc.sac}, ustry ${inputs.ustry.sac}, max_weekly_limit ${MAX_WEEKLY_LIMIT} (100 USDC)`,
  );
  out(`  write config/mainnet.json`);
  out(
    `agent key   ${agent ? `sha256 ${agent.keyHash}` : "not given (--agent-public-key); add it to config/mainnet.json before any keeper's pass"}`,
  );

  if (key === null) {
    out("\ndry run: nothing was signed or sent. Add --confirm to deploy.");
    return;
  }
  if (balance === null || balance < needed) {
    throw new Error(
      `the deployer has ${balance === null ? "no account" : xlm(balance)}; needs at least ${xlm(needed)}`,
    );
  }
  // Each step's estimate line, with the inclusion fee the script offers (the lines count 100).
  const boundOf = (step: string) => {
    const line = estimate.lines.find((l) => l.step === step && l.payer === "deployer");
    const extra = BigInt(inclusionFee - Number(BASE_FEE));
    return line === undefined
      ? null
      : {
          step,
          stroops: BigInt(line.stroops) + extra,
          // Only instantiations get the fallback bound as a floor (feeRefusal).
          floor: step.startsWith("instantiate ") ? BigInt(FALLBACK_INSTANTIATION) + extra : 0n,
        };
  };
  out(`\nsending real mainnet transactions in ${PAUSE_SECONDS} s; press Ctrl-C to stop`);
  await new Promise((r) => setTimeout(r, PAUSE_SECONDS * 1000));

  const record: MainnetRecord = previous ?? {
    network: "mainnet",
    status: "partial",
    deployedAt: new Date().toISOString(),
    deployer: key.publicKey(),
    wasm: {},
    contracts: {},
    transactions: {},
  };
  writeRecord(record);

  for (const name of MAINNET_WASM) {
    const expected = sums[name] ?? "";
    if (await codeIsLive(mainnet, expected)) {
      record.wasm[name] = expected;
      out(`already on mainnet: ${name} ${expected}`);
      writeRecord(record);
      continue;
    }
    const res = await submit(
      mainnet,
      key,
      Operation.uploadContractWasm({ wasm: wasm.get(name) ?? new Uint8Array() }),
      inclusionFee,
      boundOf(`upload ${name}`),
    );
    const hash = res.returnValue ? toHex(scValToNative(res.returnValue) as Uint8Array) : "";
    if (hash !== expected)
      throw new Error(`upload of ${name} returned hash ${hash}, expected ${expected}`);
    record.wasm[name] = hash;
    record.transactions[`upload ${name}`] = res.hash;
    writeRecord(record);
    out(`uploaded ${name} ${hash} in ${res.hash}`);
  }

  const deploy = async (
    label: ContractName,
    wasmName: string,
    args: xdr.ScVal[],
  ): Promise<string> => {
    const expected = sums[wasmName] ?? "";
    // A fixed salt per contract makes its address known before it is sent,
    // so a rerun finds a deployment whose result this run never saw.
    const salt = createHash("sha256").update(`bondfire mainnet ${label}`).digest();
    const predicted = contractAddress(mainnet.network.passphrase, key.publicKey(), salt);
    const recorded = record.contracts[label];
    if (recorded !== undefined && recorded !== predicted) {
      throw new Error(`recorded ${label} ${recorded} is not the expected ${predicted}`);
    }
    if ((await mainnet.rpc.getLedgerEntries(instanceKey(predicted))).entries.length > 0) {
      if ((await contractWasmHash(mainnet, predicted)) !== expected) {
        throw new Error(`${label} ${predicted} exists but does not run ${wasmName}`);
      }
      record.contracts[label] = predicted;
      writeRecord(record);
      out(`already on mainnet: ${label} ${predicted}, runs ${wasmName}`);
      return predicted;
    }
    const res = await submit(
      mainnet,
      key,
      Operation.createCustomContract({
        address: new Address(key.publicKey()),
        wasmHash: fromHex(expected),
        constructorArgs: args,
        salt,
      }),
      inclusionFee,
      boundOf(`instantiate ${wasmName}`),
    );
    if (res.returnValue === null) throw new Error(`deploy of ${label} returned no address`);
    const id = scValToNative(res.returnValue) as string;
    if (id !== predicted)
      throw new Error(`deploy of ${label} returned ${id}, expected ${predicted}`);
    record.contracts[label] = id;
    record.transactions[`deploy ${label}`] = res.hash;
    writeRecord(record);
    out(`deployed ${label} ${id} in ${res.hash}`);
    return id;
  };

  const ids: Partial<Record<ContractName, string>> = {};
  for (const [label, name] of SHARED) ids[label] = await deploy(label, name, []);
  const need = (label: ContractName): string => {
    const v = ids[label];
    if (v === undefined) throw new Error(`no ${label}`);
    return v;
  };
  ids.factory = await deploy("factory", "bondfire_factory", [
    bytes(fromHex(sums["bondfire_vault"] ?? "")),
    struct({
      mldsa_verifier: addr(need("mldsaVerifier")),
      lms_verifier: addr(need("lmsVerifier")),
      spending_limit: addr(need("spendingLimit")),
      swap_guard: addr(need("swapGuard")),
      pool: addr(inputs.pool.address),
      usdc: addr(inputs.usdc.sac),
      ustry: addr(inputs.ustry.sac),
      usdc_idx: u32(checked.usdcIdx),
      ustry_idx: u32(checked.ustryIdx),
      max_weekly_limit: i128(MAX_WEEKLY_LIMIT),
    }),
  ]);

  // The factory may come from an earlier run (reused by its fixed address,
  // checked by wasm hash only). Read its vault hash and configuration back,
  // so the complete record never names inputs the factory does not have.
  await verifyFactory(mainnet, ids.factory, sums["bondfire_vault"] ?? "", {
    mldsa_verifier: need("mldsaVerifier"),
    lms_verifier: need("lmsVerifier"),
    spending_limit: need("spendingLimit"),
    swap_guard: need("swapGuard"),
    pool: inputs.pool.address,
    usdc: inputs.usdc.sac,
    ustry: inputs.ustry.sac,
    usdc_idx: checked.usdcIdx,
    ustry_idx: checked.ustryIdx,
    max_weekly_limit: MAX_WEEKLY_LIMIT,
  });
  out(`factory ${ids.factory}: vault wasm and configuration read back and match`);

  const complete: MainnetRecord = {
    ...record,
    status: "complete",
    deployedAt: new Date().toISOString(),
    assets: {
      usdc: inputs.usdc.sac,
      usdcIssuer: inputs.usdc.issuer,
      ustry: inputs.ustry.sac,
      ustryIssuer: inputs.ustry.issuer,
      ustryLabel: "USTRY (Etherfuse)",
    },
    pool: {
      address: inputs.pool.address,
      router: inputs.pool.router,
      wasmHash: inputs.pool.wasmHash,
      usdcIdx: checked.usdcIdx,
      ustryIdx: checked.ustryIdx,
      feeFraction: inputs.pool.feeFraction,
    },
    navFeed: inputs.navFeed,
    maxWeeklyLimit: MAX_WEEKLY_LIMIT.toString(),
    ...(agent ? { agent } : {}),
  };
  writeRecord(complete);
  out(`wrote config/mainnet.json (factory ${ids.factory})`);
  const after = await nativeBalance(mainnet, key.publicKey());
  if (after !== null) out(`spent ${xlm(balance - after)}; balance now ${xlm(after)}`);
}
