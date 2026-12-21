/**
 * The transactions of a mainnet deployment, one after the other: six wasm
 * uploads, the four shared contracts, the factory and its read-back. The
 * chain, the key and the record are the caller's. `deploy-mainnet.ts` calls
 * this with mainnet after its checks, `--confirm` and the countdown;
 * `rehearsal.ts` calls the same code with testnet.
 */
import { createHash } from "node:crypto";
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

import type { Chain, SorobanResult } from "../packages/core/src/chain.ts";
import { toDecimal } from "../packages/core/src/entry/units.ts";
import { fromHex, toHex } from "../packages/core/src/hex.ts";
import { addr, bytes, i128, struct, u32 } from "../packages/core/src/scval.ts";
import { contractWasmHash, instanceKey } from "./mainnet-check.ts";
import { FALLBACK_INSTANTIATION, MAINNET_WASM, type CostLine } from "./mainnet-estimate.ts";

/** The deployment record, saved after every transaction (`config/mainnet.json`). */
export interface DeployRecord {
  network: string;
  status: "partial" | "complete";
  deployedAt: string;
  deployer: string;
  wasm: Record<string, string>;
  contracts: Partial<Record<ContractName, string>>;
  transactions: Record<string, string>;
  [key: string]: unknown;
}

export type ContractName =
  "mldsaVerifier" | "lmsVerifier" | "swapGuard" | "spendingLimit" | "factory";

export const SHARED: [ContractName, (typeof MAINNET_WASM)[number]][] = [
  ["mldsaVerifier", "bondfire_verifier_ml_dsa_65"],
  ["lmsVerifier", "bondfire_verifier_lms"],
  ["swapGuard", "bondfire_swap_guard"],
  ["spendingLimit", "multisig_spending_limit_policy_example"],
];

export const xlm = (stroops: bigint) =>
  `${stroops < 0n ? `-${toDecimal(-stroops)}` : toDecimal(stroops)} XLM`;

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

/** A step's estimate line: its fee, and the fee below which it is never refused. */
export interface FeeBound {
  step: string;
  stroops: bigint;
  floor: bigint;
}

/**
 * The {@link FeeBound} of each step the deployer pays, from the estimate's
 * lines, with the inclusion fee the script offers (the lines count 100).
 * Only instantiations get the fallback bound as a floor ({@link feeRefusal}).
 */
export function stepBounds(
  lines: readonly CostLine[],
  inclusionFee: number,
): (step: string) => FeeBound | null {
  const extra = BigInt(inclusionFee - Number(BASE_FEE));
  return (step) => {
    const line = lines.find((l) => l.step === step && l.payer === "deployer");
    if (line === undefined) return null;
    const floor = step.startsWith("instantiate ") ? BigInt(FALLBACK_INSTANTIATION) + extra : 0n;
    return { step, stroops: BigInt(line.stroops) + extra, floor };
  };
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
  bound: FeeBound | null,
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

/** True when `hash` is uploaded and live on `chain`. */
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

/** What {@link runDeploySteps} deploys, where, and as whom. */
export interface DeploySteps {
  chain: Chain;
  key: Keypair;
  /** Wasm by name, and the SHA-256 each must have. */
  wasm: ReadonlyMap<string, Uint8Array>;
  sums: Readonly<Record<string, string>>;
  /** The factory's configuration, besides the contracts deployed here. */
  inputs: {
    pool: string;
    usdc: string;
    ustry: string;
    usdcIdx: number;
    ustryIdx: number;
    maxWeeklyLimit: bigint;
  };
  inclusionFee: number;
  /** A step's estimate line; null when it has none. */
  boundOf: (step: string) => FeeBound | null;
  /** Filled in as steps land; `save` persists it after each. */
  record: DeployRecord;
  save: () => void;
  out: (line: string) => void;
}

/**
 * Runs every step that is not on chain yet and returns the factory's
 * address. A rerun after a stop finds uploads by hash and contracts by
 * their fixed address, so nothing is paid twice.
 */
export async function runDeploySteps(d: DeploySteps): Promise<string> {
  const { chain, key, wasm, sums, inputs, inclusionFee, boundOf, record, save, out } = d;
  for (const name of MAINNET_WASM) {
    const expected = sums[name] ?? "";
    if (await codeIsLive(chain, expected)) {
      record.wasm[name] = expected;
      out(`already on ${chain.network.name}: ${name} ${expected}`);
      save();
      continue;
    }
    const res = await submit(
      chain,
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
    save();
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
    const predicted = contractAddress(chain.network.passphrase, key.publicKey(), salt);
    const recorded = record.contracts[label];
    if (recorded !== undefined && recorded !== predicted) {
      throw new Error(`recorded ${label} ${recorded} is not the expected ${predicted}`);
    }
    if ((await chain.rpc.getLedgerEntries(instanceKey(predicted))).entries.length > 0) {
      if ((await contractWasmHash(chain, predicted)) !== expected) {
        throw new Error(`${label} ${predicted} exists but does not run ${wasmName}`);
      }
      record.contracts[label] = predicted;
      save();
      out(`already on ${chain.network.name}: ${label} ${predicted}, runs ${wasmName}`);
      return predicted;
    }
    const res = await submit(
      chain,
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
    save();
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
      pool: addr(inputs.pool),
      usdc: addr(inputs.usdc),
      ustry: addr(inputs.ustry),
      usdc_idx: u32(inputs.usdcIdx),
      ustry_idx: u32(inputs.ustryIdx),
      max_weekly_limit: i128(inputs.maxWeeklyLimit),
    }),
  ]);

  // The factory may come from an earlier run (reused by its fixed address,
  // checked by wasm hash only). Read its vault hash and configuration back,
  // so the complete record never names inputs the factory does not have.
  await verifyFactory(chain, ids.factory, sums["bondfire_vault"] ?? "", {
    mldsa_verifier: need("mldsaVerifier"),
    lms_verifier: need("lmsVerifier"),
    spending_limit: need("spendingLimit"),
    swap_guard: need("swapGuard"),
    pool: inputs.pool,
    usdc: inputs.usdc,
    ustry: inputs.ustry,
    usdc_idx: inputs.usdcIdx,
    ustry_idx: inputs.ustryIdx,
    max_weekly_limit: inputs.maxWeeklyLimit,
  });
  out(`factory ${ids.factory}: vault wasm and configuration read back and match`);
  return ids.factory;
}
