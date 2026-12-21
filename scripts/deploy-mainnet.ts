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
import { BASE_FEE, Keypair, StrKey } from "@stellar/stellar-sdk";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import { toUnits } from "../packages/core/src/entry/units.ts";
import { fromHex } from "../packages/core/src/hex.ts";
import { SHARED, runDeploySteps, stepBounds, xlm, type DeployRecord } from "./deploy-steps.ts";
import { checkMainnet } from "./mainnet-check.ts";
import { MAINNET_WASM, estimateMainnetCost, printEstimate } from "./mainnet-estimate.ts";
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
  /** Another mainnet RPC server than the default one. */
  rpcUrl: string | undefined;
}

const out = (line: string) => process.stdout.write(`${line}\n`);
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

function readRecord(): DeployRecord | null {
  if (!existsSync(RECORD)) return null;
  return JSON.parse(readFileSync(RECORD, "utf8")) as DeployRecord;
}

function writeRecord(record: DeployRecord): void {
  mkdirSync(join(ROOT, "config"), { recursive: true });
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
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

  const mainnet = new Chain({
    ...NETWORKS.mainnet,
    ...(opts.rpcUrl === undefined ? {} : { rpcUrl: opts.rpcUrl }),
  });
  out("\n== read-only check of the pinned mainnet inputs ==");
  const checked = await checkMainnet(
    (line) => out(`ok  ${line}`),
    (line) => out(`warn ${line}`),
    mainnet,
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
  const estimate = await estimateMainnetCost(mainnet, deployer ?? undefined);
  printEstimate(estimate, out);
  const deploymentBound =
    estimate.lines
      .filter((l) => l.payer === "deployer")
      .reduce((a, l) => a + BigInt(l.stroops), 0n) + DEPLOYER_MIN_BALANCE;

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
    `agent key   ${agent ? `sha256 ${agent.keyHash}` : "not given; --confirm needs --agent-public-key FILE"}`,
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
  out(`\nsending real mainnet transactions in ${PAUSE_SECONDS} s; press Ctrl-C to stop`);
  await new Promise((r) => setTimeout(r, PAUSE_SECONDS * 1000));

  const record: DeployRecord = previous ?? {
    network: "mainnet",
    status: "partial",
    deployedAt: new Date().toISOString(),
    deployer: key.publicKey(),
    wasm: {},
    contracts: {},
    transactions: {},
  };
  writeRecord(record);

  const factory = await runDeploySteps({
    chain: mainnet,
    key,
    wasm,
    sums,
    inputs: {
      pool: inputs.pool.address,
      usdc: inputs.usdc.sac,
      ustry: inputs.ustry.sac,
      usdcIdx: checked.usdcIdx,
      ustryIdx: checked.ustryIdx,
      maxWeeklyLimit: MAX_WEEKLY_LIMIT,
    },
    inclusionFee,
    boundOf: stepBounds(estimate.lines, inclusionFee),
    record,
    save: () => {
      writeRecord(record);
    },
    out,
  });

  const complete: DeployRecord = {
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
  out(`wrote config/mainnet.json (factory ${factory})`);
  const after = await nativeBalance(mainnet, key.publicKey());
  if (after !== null) out(`spent ${xlm(balance - after)}; balance now ${xlm(after)}`);
}
