/**
 * Checks Bondfire's claims against testnet (sections 1-5) and mainnet
 * (section 6), read-only and with no key:
 *
 *   npm run proof                 # sections 2-4 check the newest camp with a live
 *                                 # pass for the hosted keeper's key
 *   npm run proof -- --camp C...  # checks this camp instead
 *
 * Every line prints the claim, the on-chain reference and PASS or FAIL from
 * a live read (Stellar RPC and Horizon). Nothing is signed or submitted: the
 * refusals in section 4 are simulations. A check a public server does not
 * answer is NOT CHECKED; when the testnet RPC server cannot be reached at all
 * the proof stops with one line. Exits 1 if any check fails or is not
 * checked, 2 on a wrong command line.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { StrKey, type rpc } from "@stellar/stellar-sdk";

import { countInvocations, signVaultEntry } from "../packages/core/src/auth.ts";
import { calls, minOutFloor, prepareCampCall, SimulationError } from "../packages/core/src/camp.ts";
import { Chain, NETWORKS, RpcRefusedError } from "../packages/core/src/chain.ts";
import { fromHex } from "../packages/core/src/hex.ts";
import { addr, u32 } from "../packages/core/src/scval.ts";
import { toDecimal } from "../packages/core/src/entry/units.ts";
import {
  PERIOD_DAY,
  PERIOD_MONTH,
  PERIOD_WEEK,
  decodeKeeperInfo,
  periodTotal,
  planError,
  type Plan,
} from "../packages/core/src/entry/plan.ts";
import { isTransportError, txLink as explorerTx, unreachable } from "./cli.ts";
import { compareDeployment, readDeployment, type DeploymentRecord } from "./deployment.ts";
import {
  NoAnswerError,
  bothOwners,
  decodeRecorded,
  external,
  field,
  hex,
  isMainnetBuy,
  isMainnetPass,
  isMainnetTakeOut,
  isNoAnswer,
  list,
  ownerRuleNeedsBoth,
  text,
  type HorizonOp,
  type HorizonTx,
  type MainnetNames,
  type Recorded,
} from "./onchain.ts";
import { MAINNET_RECORDED, RECORDED } from "./recorded.ts";

const USAGE = "usage: npm run proof [-- --camp C...]";

interface Config {
  deployedAt: string;
  deployer: string;
  wasm: Record<string, string>;
  contracts: {
    factory: string;
    mldsaVerifier: string;
    lmsVerifier: string;
    swapGuard: string;
    spendingLimit: string;
  };
  assets: { usdc: string; ustry: string; ustryLabel: string };
  pool: { address: string; wasmHash: string };
  agent: { keyHash: string };
  replaced?: { at: string }[];
}

const config = JSON.parse(
  readFileSync(new URL("../config/testnet.json", import.meta.url), "utf8"),
) as Config;
// `Chain` tries a read again when the public RPC refuses a burst.
const chain = new Chain(NETWORKS.testnet);
const EXPLORER = "https://stellar.expert/explorer/testnet";
const txLink = (hash: string) => explorerTx("testnet", hash);
const contractLink = (id: string) => `${EXPLORER}/contract/${id}`;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** OpenZeppelin `SmartAccountError::UnvalidatedContext`. */
const UNVALIDATED_CONTEXT = 3002;
/** The ML-DSA-65 verifier's `BadSigLength`: the placeholder signature's refusal. */
const ML_DSA_BAD_SIG_LENGTH = 5101;

/** Base units (7 decimals) as a plain decimal, integers only: 481259 -> "0.0481259". */
const decimal = (n: bigint) => toDecimal(n).replace(/\.?0+$/, "");
/** Base units with the amount they stand for: `100000000 (10 USDC)`. */
function units(raw: unknown, code: string): string {
  const n = typeof raw === "bigint" ? raw : /^\d+$/.test(text(raw)) ? BigInt(text(raw)) : null;
  return n === null ? `${text(raw) || "?"} ${code} units` : `${n} (${decimal(n)} ${code})`;
}

/** `up to 2 USDC every day, and one more on a dip`. */
function planWords(plan: Plan): string {
  const every =
    { [PERIOD_DAY]: "day", [PERIOD_WEEK]: "week", [PERIOD_MONTH]: "30 days" }[plan.period] ??
    `${plan.period} ledgers`;
  return `up to ${decimal(plan.amount)} USDC every ${every}${plan.buys === 2 ? ", and one more on a dip" : ""}`;
}

let failures = 0;
function check(ok: boolean, claim: string, refs: string[]): void {
  if (!ok) failures++;
  process.stdout.write(`[${ok ? "PASS" : "FAIL"}] ${claim}\n`);
  for (const ref of refs) process.stdout.write(`       ${ref}\n`);
}
function section(title: string): void {
  process.stdout.write(`\n${title}\n`);
}
let unread = 0;
/**
 * Runs a check. A server that keeps refusing says nothing about the
 * claim, so that check is NOT CHECKED rather than FAIL; any other exception
 * (missing contract, wrong data) is a FAIL.
 */
async function attempt(claim: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    // No answer at all says nothing about any claim: stop (see main).
    if (isTransportError(err) && !(err instanceof NoAnswerError)) throw err;
    refusedOrWrong(claim, err);
  }
}
/** Prints a check that threw: NOT CHECKED when a server gave no answer, else FAIL. */
function refusedOrWrong(claim: string, err: unknown): void {
  const why = err instanceof Error ? err.message : JSON.stringify(err);
  if (isNoAnswer(err)) {
    unread++;
    process.stdout.write(`[NOT CHECKED] ${claim}\n       could not check, no answer: ${why}\n`);
  } else {
    check(false, claim, [`error: ${why}`]);
  }
}

// ---------- 1. contracts ----------

/** SHA-256 of every `wasm/<name>.wasm` in this repository, by name. */
function localWasm(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(new URL("../wasm/", import.meta.url))) {
    if (!name.endsWith(".wasm")) continue;
    const bytes = readFileSync(new URL(`../wasm/${name}`, import.meta.url));
    files[name.replace(/\.wasm$/, "")] = sha256(bytes);
  }
  return files;
}

async function contracts(): Promise<void> {
  section("1. The testnet contracts run the wasm built from this repository");
  const files = localWasm();
  const targets: [label: string, id: string, wasm: string][] = [
    ["factory", config.contracts.factory, "bondfire_factory"],
    ["ML-DSA-65 verifier", config.contracts.mldsaVerifier, "bondfire_verifier_ml_dsa_65"],
    ["LMS verifier", config.contracts.lmsVerifier, "bondfire_verifier_lms"],
    ["swap guard", config.contracts.swapGuard, "bondfire_swap_guard"],
    [
      "spending-limit policy (OpenZeppelin example)",
      config.contracts.spendingLimit,
      "multisig_spending_limit_policy_example",
    ],
    [config.assets.ustryLabel, config.assets.ustry, "bondfire_practice_token"],
  ];
  for (const [label, id, wasm] of targets) {
    await attempt(`${label} runs wasm/${wasm}.wasm`, async () => {
      const onChain = sha256(await chain.rpc.getContractWasmByContractId(id));
      const local = files[wasm] ?? "missing";
      check(onChain === local, `${label} runs wasm/${wasm}.wasm`, [
        `contract ${id}`,
        `wasm sha256 on chain ${onChain}`,
        `wasm sha256 in repo  ${local}`,
        contractLink(id),
      ]);
    });
  }
  await attempt("the factory deploys every camp from wasm/bondfire_vault.wasm", async () => {
    const pinned = hex(await chain.read(config.contracts.factory, "vault_wasm_hash"));
    const local = files["bondfire_vault"] ?? "missing";
    check(pinned === local, "the factory deploys every camp from wasm/bondfire_vault.wasm", [
      `factory.vault_wasm_hash() = ${pinned}`,
      `wasm sha256 in repo        ${local}`,
    ]);
  });
}

// ---------- 2 and 3. a camp ----------

interface Camp {
  id: string;
  keeper: unknown;
}

/** Camps read in parallel per batch while scanning the factory. */
const SCAN_BATCH = 10;

/**
 * The newest camp with a live pass for the keeper key in the config,
 * preferring one that holds USDC, so the withdrawal attempts ask for real money.
 * Scans every camp the factory made: `npm run demo` adds camps whose keeper
 * key is a throwaway one, so the config keeper's camps can be far back.
 */
async function findCamp(latest: number): Promise<Camp | null> {
  const count = Number(await chain.read(config.contracts.factory, "vault_count"));
  let fallback: Camp | null = null;
  for (let top = count - 1; top >= 0; top -= SCAN_BATCH) {
    const indexes: number[] = [];
    for (let i = top; i > top - SCAN_BATCH && i >= 0; i--) indexes.push(i);
    const batch = await Promise.all(
      indexes.map(async (i): Promise<(Camp & { usdc: bigint }) | null> => {
        const id = text(await chain.read(config.contracts.factory, "vault_at", [u32(i)]));
        const keeper = await chain.read(id, "keeper");
        if (hex(field(keeper, "agent_key_hash")) !== config.agent.keyHash) return null;
        if (Number(field(keeper, "valid_until")) <= latest) return null;
        const usdc = (await chain.read(config.assets.usdc, "balance", [addr(id)])) as bigint;
        return { id, keeper, usdc };
      }),
    );
    for (const c of batch) {
      if (c === null) continue;
      if (c.usdc > 0n) return { id: c.id, keeper: c.keeper };
      fallback ??= { id: c.id, keeper: c.keeper };
    }
  }
  return fallback;
}

async function loadCamp(id: string): Promise<Camp> {
  return { id, keeper: await chain.read(id, "keeper") };
}

async function owner(camp: Camp): Promise<void> {
  section(`2. The camp's owner is two post-quantum signatures (camp ${camp.id})`);
  process.stdout.write(`       ${contractLink(camp.id)}\n`);
  await attempt("the camp was made by the factory from the vault wasm", async () => {
    const made = (await chain.read(config.contracts.factory, "is_vault", [addr(camp.id)])) === true;
    const wasm = sha256(await chain.rpc.getContractWasmByContractId(camp.id));
    const vault = hex(await chain.read(config.contracts.factory, "vault_wasm_hash"));
    check(made && wasm === vault, "the camp was made by the factory from the vault wasm", [
      `factory.is_vault(camp) = ${String(made)}`,
      `camp wasm sha256 ${wasm}`,
    ]);
  });
  await attempt("rule 0 (owner) needs both an ML-DSA-65 and an LMS signature", async () => {
    const rule = await chain.read(camp.id, "get_context_rule", [u32(0)]);
    const signers = list(field(rule, "signers"));
    const ok = ownerRuleNeedsBoth(rule, config.contracts);
    check(ok, "rule 0 (owner) needs both an ML-DSA-65 and an LMS signature (2 of 2)", [
      `get_context_rule(0): type ${text(field(rule, "context_type", 0))}, ${signers.length} signers, ${list(field(rule, "policies")).length} policies, no expiry`,
      `signer 1: ML-DSA-65 verifier ${config.contracts.mldsaVerifier}`,
      `signer 2: LMS verifier       ${config.contracts.lmsVerifier}`,
      "with no policy, OpenZeppelin stellar-accounts requires every signer of the rule",
      "Rust tests: vault owner_needs_both_sigs and owner_sig_rejected_with_wrong_lms_signature,",
      "integration owner_auth_rejects_another_mldsa_key (a valid ML-DSA signature of another key)",
    ]);
  });
  await attempt("an owner action with no owner signature is refused", async () => {
    const call = calls.transfer(config.assets.usdc, camp.id, config.deployer, 1n);
    const r = await simulateAs(camp, call, 0, []);
    check(
      r.refused && r.codes[0] === UNVALIDATED_CONTEXT,
      "an owner action (moving 1 USDC unit out) under rule 0 with no owner signature is refused",
      [
        `refused with Error(Contract, #${r.codes.join(", #")}) - ${r.detail} (simulated, nothing is sent)`,
      ],
    );
  });
}

async function keeperRules(camp: Camp): Promise<{ buy: number; pay: number }> {
  section("3. The keeper can only buy, inside limits the chain enforces");
  const pass = decodeKeeperInfo(camp.keeper);
  if (pass === null) throw new Error("the camp has no keeper's pass");
  const { buyRule: buy, payRule: pay, maxPrice } = pass;
  await attempt("the camp's pass is a plan inside the factory's maximum", async () => {
    const most = field(await chain.read(config.contracts.factory, "config"), "max_weekly_limit");
    check(
      typeof most === "bigint" && planError(pass, most) === null,
      "the camp's pass is a plan inside the factory's maximum",
      [
        `keeper(): ${planWords(pass)}, ceiling ${units(maxPrice, "USDC per pUSTRY")}, until ledger ${pass.validUntil}`,
        `the most its buys may spend together: ${units(periodTotal(pass), "USDC")} in any ${pass.period} ledgers`,
        `factory max_weekly_limit ${units(most, "USDC")}: the maximum for a week or 30 days, a seventh of it for a day`,
        "the chain cannot tell a dip buy from a regular one: only the keeper's own rule keeps the second buy for a dip",
      ],
    );
  });
  await attempt("the camp has exactly three rules", async () => {
    const count = Number(await chain.read(camp.id, "get_context_rules_count"));
    check(count === 3, "the camp has exactly three rules: owner, keeper buy, keeper pay", [
      `get_context_rules_count() = ${count}; the vault exports no other rule management`,
    ]);
  });
  await attempt("the keeper buy rule", async () => {
    const rule = await chain.read(camp.id, "get_context_rule", [u32(buy)]);
    const signers = list(field(rule, "signers")).map(external);
    const policies = list(field(rule, "policies")).map(text);
    const terms = await chain.read(config.contracts.swapGuard, "rule", [addr(camp.id), u32(buy)]);
    const ok =
      field(rule, "context_type", 0) === "CallContract" &&
      field(rule, "context_type", 1) === config.pool.address &&
      signers.length === 1 &&
      signers[0]?.verifier === config.contracts.mldsaVerifier &&
      signers[0].key === config.agent.keyHash &&
      policies.length === 1 &&
      policies[0] === config.contracts.swapGuard &&
      field(terms, "per_buy_max") === pass.amount &&
      field(terms, "max_price") === maxPrice;
    check(
      ok,
      "the keeper buy rule covers only calls to the pool and is limited by the swap guard",
      [
        `get_context_rule(${buy}): CallContract ${text(field(rule, "context_type", 1))}`,
        `signer: ML-DSA-65 key hash ${signers[0]?.key ?? "?"} (the hosted keeper's key, config agent.keyHash)`,
        `swap guard ${config.contracts.swapGuard}: per buy max ${units(field(terms, "per_buy_max"), "USDC")}, price ceiling ${units(field(terms, "max_price"), "USDC per pUSTRY")}`,
      ],
    );
  });
  await attempt("the keeper pay rule", async () => {
    const rule = await chain.read(camp.id, "get_context_rule", [u32(pay)]);
    const policies = list(field(rule, "policies")).map(text);
    const limit = await chain.read(config.contracts.spendingLimit, "get_spending_limit_data", [
      u32(pay),
      addr(camp.id),
    ]);
    const ok =
      field(rule, "context_type", 0) === "CallContract" &&
      field(rule, "context_type", 1) === config.assets.usdc &&
      policies.length === 2 &&
      policies.includes(config.contracts.spendingLimit) &&
      policies.includes(config.contracts.swapGuard) &&
      field(limit, "spending_limit") === periodTotal(pass) &&
      field(limit, "period_ledgers") === pass.period;
    check(
      ok,
      "the keeper pay rule covers only USDC calls, under the spending-limit policy and the swap guard",
      [
        `get_context_rule(${pay}): CallContract ${text(field(rule, "context_type", 1))}`,
        `spending limit ${config.contracts.spendingLimit}: ${units(field(limit, "spending_limit"), "USDC")} per ${text(field(limit, "period_ledgers"))} ledgers`,
        `spent in the current window: ${units(field(limit, "cached_total_spent"), "USDC")}`,
      ],
    );
  });
  return { buy, pay };
}

// ---------- 4. the keeper cannot withdraw ----------

/**
 * The keeper's real public key hash with a placeholder signature: the
 * keeper's private key is not needed to see where the camp refuses.
 */
const KEEPER_PLACEHOLDER = [
  {
    verifier: config.contracts.mldsaVerifier,
    keyData: fromHex(config.agent.keyHash),
    sigData: new Uint8Array(64),
  },
];

/** Simulates `call` authorized under `rule` by `signatures` (the keeper's key by default). */
async function simulateAs(
  camp: Camp,
  call: ReturnType<typeof calls.transfer>,
  rule: number,
  signatures = KEEPER_PLACEHOLDER,
): Promise<{ refused: boolean; codes: number[]; detail: string }> {
  try {
    await prepareCampCall(chain, config.deployer, call, camp.id, (entry, latest) =>
      signVaultEntry(entry, {
        networkPassphrase: chain.network.passphrase,
        expirationLedger: latest + 12,
        ruleIds: new Array<number>(countInvocations(entry.rootInvocation)).fill(rule),
        sign: () => signatures,
      }),
    );
    return { refused: false, codes: [], detail: "simulation passed" };
  } catch (err) {
    if (!(err instanceof SimulationError)) throw err;
    const codes = [...new Set([err.contractCode, ...err.eventCodes])].filter(
      (c): c is number => c !== null,
    );
    return { refused: true, codes, detail: err.detail.split("\n")[0] ?? "" };
  }
}

async function noWithdraw(camp: Camp, rules: { buy: number; pay: number }): Promise<void> {
  section("4. The keeper cannot withdraw (simulated, nothing is sent)");
  // The camp's whole USDC balance, read just before each attempt (keeper buys
  // keep changing it), to an account with a USDC trustline: the deployer's.
  const takeAll = async () => {
    const all = (await chain.read(config.assets.usdc, "balance", [addr(camp.id)])) as bigint;
    return { call: calls.transfer(config.assets.usdc, camp.id, config.deployer, all), all };
  };
  // The camp's whole pUSTRY balance, the bonds themselves.
  const takeBonds = async () => {
    const all = (await chain.read(config.assets.ustry, "balance", [addr(camp.id)])) as bigint;
    return { call: calls.transfer(config.assets.ustry, camp.id, config.deployer, all), all };
  };
  const revoke = () => Promise.resolve({ call: calls.revokeKeeper(camp.id), all: null });
  type Make = typeof takeAll | typeof revoke;
  const notSigner = [
    "#3002 is OpenZeppelin UnvalidatedContext: rule 0 covers every call, but the keeper's key",
    "is not one of its signers; it is raised before any signature is checked, so holding",
    "the keeper's key would not change it",
  ];
  const notCovered = [
    "#3002 is OpenZeppelin UnvalidatedContext: the rule does not cover this call; it is",
    "raised before any signature is checked, so holding the keeper's key would not change it",
  ];
  const structural: [claim: string, make: Make, rule: number, why: string[], unit: string][] = [
    [
      "moving all of the camp's USDC to another account under rule 0",
      takeAll,
      0,
      notSigner,
      "USDC",
    ],
    [
      `moving all of the camp's USDC to another account under the keeper buy rule (${rules.buy})`,
      takeAll,
      rules.buy,
      notCovered,
      "USDC",
    ],
    [
      `revoking or changing its own pass (revoke_keeper) under the keeper pay rule (${rules.pay})`,
      revoke,
      rules.pay,
      notCovered,
      "",
    ],
  ];
  // Always attempted, even when the camp holds no pUSTRY right now: the refusal
  // comes from the camp's authorization check, before any balance check.
  structural.push(
    [
      "moving all of the camp's pUSTRY to another account under rule 0",
      takeBonds,
      0,
      notSigner,
      "pUSTRY",
    ],
    [
      `moving all of the camp's pUSTRY under the keeper buy rule (${rules.buy})`,
      takeBonds,
      rules.buy,
      notCovered,
      "pUSTRY",
    ],
    [
      `moving all of the camp's pUSTRY under the keeper pay rule (${rules.pay})`,
      takeBonds,
      rules.pay,
      notCovered,
      "pUSTRY",
    ],
  );
  for (const [claim, make, rule, why, unit] of structural) {
    await attempt(`keeper refused: ${claim}`, async () => {
      const { call, all } = await make();
      const r = await simulateAs(camp, call, rule);
      const amount =
        all === null ? "" : ` (${units(all, unit)}, the camp's balance at this moment)`;
      check(r.refused && r.codes[0] === UNVALIDATED_CONTEXT, `keeper refused: ${claim}`, [
        `refused with Error(Contract, #${r.codes.join(", #")})${amount} - ${r.detail}`,
        ...why,
      ]);
    });
  }
  await attempt("keeper refused: moving USDC under the keeper pay rule", async () => {
    const { call, all } = await takeAll();
    const r = await simulateAs(camp, call, rules.pay);
    check(
      r.refused && r.codes.includes(ML_DSA_BAD_SIG_LENGTH),
      `keeper refused: moving all of the camp's USDC under the keeper pay rule (${rules.pay}), here at the signature check`,
      [
        `refused with Error(Contract, #${r.codes.join(", #")}) (${units(all, "USDC")}) - ${r.detail}`,
        "this rule does cover USDC calls, so the call reaches the signature check, which the",
        "placeholder signature fails (#5101 is the ML-DSA verifier's BadSigLength). With a valid",
        "keeper signature it is still refused: #3221 from the spending limit when the amount is",
        "more than what is left of the plan's total, otherwise #5202 from the swap guard; so do",
        "the Rust tests vault agent_transfer_without_swap_fails and swap-guard",
        "agent_transfer_to_stranger_fails",
      ],
    );
  });
  process.stdout.write(
    [
      "       Signed with a real keeper key, not a placeholder: the Rogue keeper in the live app",
      "       https://bondfire-practice.onrender.com (hosted keeper key, simulated) and the",
      "       'rogue keeper rejected' lines of npm run demo (throwaway key), with codes such as",
      "       #3221 spending limit, #5202 and #5205 swap guard.",
      "",
    ].join("\n"),
  );
}

// ---------- 5. transactions on record ----------

/** Tries of one Horizon read, a second apart. */
const HORIZON_TRIES = 3;
/** Longest wait for one Horizon answer. */
const HORIZON_TIMEOUT_MS = 10_000;

/** Reads `path`. No answer, or an HTTP error other than 404 three times, is a {@link NoAnswerError}. */
async function horizon<T>(from: Chain, path: string): Promise<T> {
  const { host } = new URL(from.network.horizonUrl);
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${from.network.horizonUrl}${path}`, {
        signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
      });
    } catch (cause) {
      throw new NoAnswerError(`could not reach ${host}`, { cause });
    }
    if (res.ok) return (await res.json()) as T;
    if (res.status === 404) throw new Error(`${host} has no record of ${path}`);
    if (attempt >= HORIZON_TRIES) {
      throw new NoAnswerError(`${host} answered ${path} with HTTP ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

/** A recorded transaction, read back from Horizon and decoded. */
async function recorded(hash: string, from: Chain = chain): Promise<Recorded> {
  const [tx, ops] = await Promise.all([
    horizon<HorizonTx>(from, `/transactions/${hash}`),
    horizon<{ _embedded: { records: HorizonOp[] } }>(from, `/transactions/${hash}/operations`),
  ]);
  return decodeRecorded(tx, ops._embedded.records[0]);
}

const when = (t: HorizonTx) =>
  `ledger ${t.ledger}, ${t.created_at}, fee ${t.fee_charged} stroops (${decimal(BigInt(t.fee_charged))} XLM), paid by ${t.source_account}`;

async function history(camp: string | undefined): Promise<void> {
  section("5. Real transactions on record (read back from Horizon)");
  const live = camp === undefined ? "" : `; sections 2-4 read camp ${camp}`;
  process.stdout.write(
    `       recorded transactions of earlier camps, each camp shown on its line${live}\n`,
  );
  const both = (s: { verifier: string }[]) => bothOwners(s, config.contracts);

  await attempt("a camp was deployed through the factory", async () => {
    const r = await recorded(RECORDED.campDeploy);
    check(
      r.tx.successful && r.contract === config.contracts.factory && r.method === "deploy",
      "a camp was deployed through the factory (its constructor requires both proofs of possession)",
      [`${r.contract}.${r.method}(...)  ${when(r.tx)}`, txLink(RECORDED.campDeploy)],
    );
  });
  await attempt("the owner granted a keeper's pass with both signatures", async () => {
    const r = await recorded(RECORDED.ownerGrant);
    check(
      r.tx.successful &&
        r.method === "grant_keeper" &&
        r.contract === r.account &&
        r.ruleIds.every((id) => id === 0) &&
        both(r.signers),
      "the owner granted a keeper's pass, signed under rule 0 by ML-DSA-65 and LMS",
      [
        `${r.contract}.grant_keeper(agent ${hex(r.args[0])}, ${units(r.args[1], "USDC")} a buy, ${text(r.args[2])} buys per ${text(r.args[3])} ledgers, ceiling ${units(r.args[4], "USDC per pUSTRY")}, until ledger ${text(r.args[5])})`,
        `camp auth: rules [${r.ruleIds.join(", ")}], verifiers ${r.signers.map((s) => s.verifier).join(" + ")}`,
        when(r.tx),
        txLink(RECORDED.ownerGrant),
      ],
    );
  });
  await attempt("the keeper bought pUSTRY", async () => {
    const r = await recorded(RECORDED.keeperBuy);
    // The pass this buy used is the recorded one: same camp, and the key it names.
    const pass = await recorded(RECORDED.ownerGrant);
    const usdcOut = r.balances.find((b) => b.asset_code === "USDC" && b.from === r.account);
    check(
      r.tx.successful &&
        r.contract === config.pool.address &&
        r.method === "swap" &&
        text(r.args[0]) === r.account &&
        r.signers.length === 1 &&
        r.signers[0]?.verifier === config.contracts.mldsaVerifier &&
        r.account === pass.contract &&
        r.signers[0].key === hex(pass.args[0]) &&
        r.tx.source_account !== pass.tx.source_account &&
        usdcOut?.to === config.pool.address,
      "a keeper bought pUSTRY for that camp with its ML-DSA-65 key alone (fee account shown below)",
      [
        `${r.contract}.swap(camp ${r.account}, USDC -> pUSTRY, in ${units(r.args[3], "USDC")}, out_min ${units(r.args[4], "pUSTRY")})`,
        `camp auth: rules [${r.ruleIds.join(", ")}], one signer: keeper key hash ${r.signers[0]?.key ?? "?"}, the key the pass above names`,
        `USDC moved: ${usdcOut?.amount ?? "?"} from the camp to the pool`,
        when(r.tx),
        txLink(RECORDED.keeperBuy),
      ],
    );
  });
  await attempt("the owner took bonds out", async () => {
    const r = await recorded(RECORDED.ownerTakeOut);
    check(
      r.tx.successful &&
        r.contract === config.assets.ustry &&
        r.method === "transfer" &&
        text(r.args[0]) === r.account &&
        r.ruleIds.every((id) => id === 0) &&
        both(r.signers),
      "the owner took pUSTRY out of a camp, signed under rule 0 by ML-DSA-65 and LMS",
      [
        `${r.contract}.transfer(from camp ${r.account}, to ${text(r.args[1])}, ${units(r.args[2], "pUSTRY")})`,
        `camp auth: rules [${r.ruleIds.join(", ")}], verifiers ${r.signers.map((s) => s.verifier).join(" + ")}`,
        when(r.tx),
        txLink(RECORDED.ownerTakeOut),
      ],
    );
  });

  await attempt("a second signed swap was refused", async () => {
    const r = await recorded(RECORDED.secondSwapRefused);
    check(
      !r.tx.successful &&
        r.contract === config.pool.address &&
        r.method === "swap" &&
        text(r.args[0]) === r.account &&
        r.signers.length === 1 &&
        r.signers[0]?.verifier === config.contracts.mldsaVerifier &&
        r.signed.join() === "swap,transfer,swap" &&
        r.balances.length === 0,
      "a keeper that signed a second swap next to a real one was refused on the ledger",
      [
        `${r.contract}.swap(camp ${r.account}, in ${units(r.args[3], "USDC")}) failed; no USDC moved`,
        `the camp's keeper signed: ${r.signed.join(", ")}; the second swap was never called`,
        "the code, #5214 (swap guard, SwapInLedger), is in the diagnostic events, which RPC keeps about 7 days;",
        "the Rust test agent_phantom_swap_refused_by_the_guard asserts it",
        when(r.tx),
        txLink(RECORDED.secondSwapRefused),
      ],
    );
  });

  await planHistory(both);

  // Recent activity: the swap guard emits `buy` for every keeper buy it lets
  // through. RPC keeps about 7 days of events, so this line is informational.
  try {
    const health = await chain.rpc.getHealth();
    let cursor: string | undefined;
    let buys = 0;
    let last = "";
    for (let page = 0; page < 40; page++) {
      const filters = [{ type: "contract" as const, contractIds: [config.contracts.swapGuard] }];
      const res: rpc.Api.GetEventsResponse = await chain.rpc.getEvents(
        cursor === undefined
          ? { startLedger: health.oldestLedger + 1, filters, limit: 100 }
          : { cursor, filters, limit: 100 },
      );
      buys += res.events.length;
      last = res.events.at(-1)?.txHash ?? last;
      cursor = res.cursor;
      if (Number(BigInt(cursor.split("-")[0] ?? "0") >> 32n) >= res.latestLedger) break;
    }
    process.stdout.write(
      `[INFO] keeper buys let through by the swap guard in the last ${health.ledgerRetentionWindow} ledgers (about 7 days): ${buys}\n`,
    );
    if (last) process.stdout.write(`       latest: ${txLink(last)}\n`);
  } catch (err) {
    process.stdout.write(
      `[INFO] recent keeper buys not read: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
  if (camp !== undefined)
    process.stdout.write(`[INFO] camp checked above: ${contractLink(camp)}\n`);
}

/** The daily plan with dip buying and the change of period, from {@link RECORDED}. */
async function planHistory(both: (s: { verifier: string }[]) => boolean): Promise<void> {
  const { plan: made } = RECORDED;
  await attempt("a daily plan bought twice and no more", async () => {
    const pass = await recorded(made.grant);
    const plan = {
      amount: pass.args[1] as bigint,
      buys: Number(pass.args[2]),
      period: Number(pass.args[3]),
    };
    const keeper = hex(pass.args[0]);
    const [regular, dip, third] = await Promise.all(
      [made.regular, made.dip, made.thirdRefused].map((hash) => recorded(hash)),
    );
    if (!regular || !dip || !third) throw new Error("missing transactions");
    const byKeeper = [regular, dip, third].every(
      (r) =>
        r.contract === config.pool.address &&
        r.method === "swap" &&
        r.account === pass.contract &&
        r.signers.length === 1 &&
        r.signers[0]?.key === keeper,
    );
    const [first, second, more] = [regular, dip, third].map((r) => r.args[3] as bigint);
    if (first === undefined || second === undefined || more === undefined) {
      throw new Error("missing amounts");
    }
    /** The most a buy can have paid for one bond: what it spent over its `out_min`. */
    const paid = (r: typeof regular) =>
      ((r.args[3] as bigint) * 10_000_000n) / (r.args[4] as bigint);
    check(
      pass.tx.successful &&
        pass.method === "grant_keeper" &&
        both(pass.signers) &&
        plan.buys === 2 &&
        plan.period === PERIOD_DAY &&
        byKeeper &&
        regular.tx.successful &&
        dip.tx.successful &&
        // The keeper marks a dip buy by an odd number of base units (packages/keeper/src/due.ts).
        first === plan.amount &&
        second === plan.amount - 1n &&
        paid(dip) < paid(regular),
      "a daily plan with dip buying made its regular buy and, in a dip, one more",
      [
        `the owner signed: ${planWords(plan)}, for camp ${pass.contract}`,
        `regular buy: ${units(first, "USDC")}, at most ${decimal(paid(regular))} USDC a bond by its out_min; ${when(regular.tx)}`,
        `dip buy:     ${units(second, "USDC")}, at most ${decimal(paid(dip))} USDC a bond by its out_min; ${when(dip.tx)}`,
        "the dip was made for this test, by selling practice bonds into the practice pool",
        ...[made.grant, made.regular, made.dip].map(txLink),
      ],
    );
    check(
      !third.tx.successful &&
        third.balances.length === 0 &&
        third.signed.join() === "swap,transfer" &&
        more <= plan.amount &&
        first + second + more > periodTotal(plan) &&
        third.tx.ledger - regular.tx.ledger < plan.period &&
        minOutFloor(more, pass.args[4] as bigint) <= (third.args[4] as bigint),
      "a third buy in the same day, signed by the same keeper, was refused on the ledger",
      [
        `${units(more, "USDC")} more than the ${units(first + second, "USDC")} spent, over the plan's ${units(periodTotal(plan), "USDC")} a day; no USDC moved`,
        "the code, #3221 (OpenZeppelin SpendingLimitExceeded), is in the diagnostic events, which RPC keeps about 7 days",
        when(third.tx),
        txLink(made.thirdRefused),
      ],
    );
  });
  await attempt("a change of period waits after the last buy", async () => {
    const r = await recorded(RECORDED.change);
    const guard = config.contracts.swapGuard;
    const pass = decodeKeeperInfo(await chain.read(r.contract, "keeper"));
    if (pass === null) throw new Error("the camp has no keeper's pass");
    const stats = await chain.read(guard, "stats", [addr(r.contract)]);
    const terms = await chain.read(guard, "rule", [addr(r.contract), u32(pass.buyRule)]);
    const last = Number(field(stats, "last_buy_ledger"));
    const opens = Number(field(terms, "not_before"));
    check(
      r.tx.successful &&
        r.method === "update_keeper" &&
        r.contract === r.account &&
        r.ruleIds.every((id) => id === 0) &&
        both(r.signers) &&
        Number(r.args[2]) === PERIOD_DAY &&
        pass.period === PERIOD_DAY &&
        Number(field(stats, "buys")) === 1 &&
        last < r.tx.ledger &&
        opens === last + PERIOD_WEEK,
      "an owner changed a weekly plan to a daily one with one signature, and the first daily buy waits a week after the weekly one",
      [
        `${r.contract}.update_keeper(${units(r.args[0], "USDC")} a buy, ${text(r.args[1])} buys per ${text(r.args[2])} ledgers)`,
        `read now: the camp's last buy was in ledger ${last}; the swap guard's not_before is ${opens}, ${opens - last} ledgers later`,
        when(r.tx),
        txLink(RECORDED.change),
      ],
    );
  });
}

// ---------- 6. mainnet ----------

/** Longest wait for all the reads of one mainnet check. */
const MAINNET_DEADLINE_MS = 20_000;

interface Finding {
  ok: boolean;
  refs: string[];
}
type Outcome = { claim: string } & ({ found: Finding } | { error: unknown });

/** Fails with a {@link NoAnswerError} when `work` takes longer than the deadline. */
async function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new NoAnswerError(`no answer within ${MAINNET_DEADLINE_MS / 1000} s`));
    }, MAINNET_DEADLINE_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The mainnet checks, read-only. Started together with the testnet ones, so
 * the whole proof takes no longer, and printed by {@link mainnetSection}.
 * The contracts and the camp are read from RPC; the transactions from
 * Horizon, because RPC keeps a transaction for about 7 days only.
 */
async function mainnetChecks(): Promise<Outcome[]> {
  const main = JSON.parse(
    readFileSync(new URL("../config/mainnet.json", import.meta.url), "utf8"),
  ) as DeploymentRecord & MainnetNames & { contracts: { factory: string } };
  const net = new Chain(NETWORKS.mainnet);
  const { camp } = MAINNET_RECORDED;
  const link = (hash: string) => explorerTx("mainnet", hash);
  const campLink = `https://stellar.expert/explorer/public/contract/${camp}`;
  const rpcHost = new URL(net.network.rpcUrl).host;

  const deployment = readDeployment(net, "mainnet", main).then((onChain) =>
    compareDeployment("mainnet", main, localWasm(), onChain),
  );
  // The pool is Aquarius's own contract; its code is compared by npm run check:mainnet.
  const compared = async (about: "wasm" | "factory") => {
    const lines = (await deployment).filter((l) => l.about === about);
    return {
      ok: lines.every((l) => l.ok),
      refs: lines.map((l) => `${l.ok ? "" : "DIFFERS: "}${l.line}`),
    };
  };
  const signedBy = (r: Recorded) =>
    `camp auth: rules [${r.ruleIds.join(", ")}], verifiers ${r.signers.map((s) => s.verifier).join(" + ")}`;

  const checks: [claim: string, run: () => Promise<Finding>][] = [
    ["the mainnet contracts run the wasm in this repository", () => compared("wasm")],
    [
      "the mainnet factory deploys camps from wasm/bondfire_vault.wasm, tied to these contracts, this pool, USDC and USTRY",
      () => compared("factory"),
    ],
    [
      "the project's own mainnet camp was made by this factory from the vault wasm",
      async () => {
        const [made, code, pinned] = await Promise.all([
          net.read(main.contracts.factory, "is_vault", [addr(camp)]),
          net.rpc.getContractWasmByContractId(camp),
          net.read(main.contracts.factory, "vault_wasm_hash"),
        ]);
        const wasm = sha256(code);
        return {
          ok: made === true && wasm === hex(pinned),
          refs: [
            `factory.is_vault(${camp}) = ${String(made)}`,
            `camp wasm sha256 ${wasm}`,
            campLink,
          ],
        };
      },
    ],
    [
      "that camp's rule 0 (owner) needs both an ML-DSA-65 and an LMS signature (2 of 2)",
      async () => {
        const rule = await net.read(camp, "get_context_rule", [u32(0)]);
        const signers = list(field(rule, "signers")).map(external);
        return {
          ok: ownerRuleNeedsBoth(rule, main.contracts),
          refs: [
            `get_context_rule(0): type ${text(field(rule, "context_type", 0))}, ${signers.length} signers, ${list(field(rule, "policies")).length} policies`,
            `ML-DSA-65 verifier ${main.contracts.mldsaVerifier}, LMS verifier ${main.contracts.lmsVerifier}`,
          ],
        };
      },
    ],
    [
      "on mainnet the owner signed the keeper's pass with ML-DSA-65 and LMS",
      async () => {
        const r = await recorded(MAINNET_RECORDED.pass, net);
        return {
          ok: isMainnetPass(r, main, MAINNET_RECORDED),
          refs: [
            `${r.contract}.${r.method}(agent ${hex(r.args[0])}, ${units(r.args[1], "USDC")} a buy, ${text(r.args[2])} buys per ${text(r.args[3])} ledgers, ceiling ${units(r.args[4], "USDC per USTRY")}, until ledger ${text(r.args[5])})`,
            signedBy(r),
            when(r.tx),
            link(MAINNET_RECORDED.pass),
          ],
        };
      },
    ],
    [
      `on mainnet the keeper's ML-DSA-65 key alone bought ${decimal(MAINNET_RECORDED.ustry)} USTRY for ${decimal(MAINNET_RECORDED.usdc)} USDC, into the camp`,
      async () => {
        const r = await recorded(MAINNET_RECORDED.buy, net);
        return {
          ok: isMainnetBuy(r, main, MAINNET_RECORDED),
          refs: [
            `${r.contract}.${r.method}(camp ${text(r.args[0])}, in ${units(r.args[3], "USDC")}, out_min ${units(r.args[4], "USTRY")})`,
            ...r.balances.map(
              (b) => `moved ${b.amount} ${b.asset_code ?? "?"}: ${b.from} -> ${b.to}`,
            ),
            `camp auth: rules [${r.ruleIds.join(", ")}], ${r.signers.length} signer: key hash ${r.signers[0]?.key ?? "?"}, the key the pass names`,
            when(r.tx),
            link(MAINNET_RECORDED.buy),
          ],
        };
      },
    ],
    [
      `on mainnet the owner took the ${decimal(MAINNET_RECORDED.ustry)} USTRY out of the camp with ML-DSA-65 and LMS`,
      async () => {
        const r = await recorded(MAINNET_RECORDED.takeOut, net);
        return {
          ok: isMainnetTakeOut(r, main, MAINNET_RECORDED),
          refs: [
            `${r.contract}.${r.method}(from camp ${text(r.args[0])}, to ${text(r.args[1])}, ${units(r.args[2], "USTRY")})`,
            signedBy(r),
            when(r.tx),
            link(MAINNET_RECORDED.takeOut),
          ],
        };
      },
    ],
  ];
  return Promise.all(
    checks.map(async ([claim, run]): Promise<Outcome> => {
      try {
        return { claim, found: await inTime(run()) };
      } catch (error) {
        return {
          claim,
          error:
            isTransportError(error) && !(error instanceof NoAnswerError)
              ? new NoAnswerError(`could not reach ${rpcHost}`)
              : error,
        };
      }
    }),
  );
}

function mainnetSection(outcomes: Outcome[]): void {
  section("6. Mainnet: the real contracts and the project's own camp (read-only)");
  process.stdout.write(
    "       live state from mainnet RPC, transactions of 22 Dec 2026 read back from Horizon\n",
  );
  for (const outcome of outcomes) {
    if ("found" in outcome) check(outcome.found.ok, outcome.claim, outcome.found.refs);
    else refusedOrWrong(outcome.claim, outcome.error);
  }
}

// ---------- main ----------

/** The camp named on the command line, if any. Exits 2 with the usage on anything else. */
function chosenCamp(): string | undefined {
  let values: { camp?: string | undefined; help?: boolean | undefined };
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: { camp: { type: "string" }, help: { type: "boolean" } },
    }));
  } catch {
    process.stderr.write(`${USAGE}\n`);
    process.exit(2);
  }
  if (values.help === true) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  if (values.camp !== undefined && !StrKey.isValidContract(values.camp)) {
    process.stderr.write(`${values.camp} is not a contract address (C...). ${USAGE}\n`);
    process.exit(2);
  }
  return values.camp;
}

async function main(): Promise<void> {
  const chosen = chosenCamp();
  const replacedAt = config.replaced?.at(-1)?.at;
  process.stdout.write(
    `Bondfire proof: sections 1-5 testnet, section 6 mainnet (config/testnet.json, deployed ${config.deployedAt}${replacedAt === undefined ? "" : `; replaced since, last ${replacedAt}: docs/DEPLOYMENTS.md`})\n`,
  );
  // One read first: a network that cannot be reached prints one line, not a FAIL per claim.
  const latest = (await chain.rpc.getLatestLedger()).sequence;
  if (
    chosen !== undefined &&
    (await chain.read(config.contracts.factory, "is_vault", [addr(chosen)])) !== true
  ) {
    process.stderr.write(`${chosen} is not a Bondfire camp: the factory did not make it.\n`);
    process.exit(2);
  }
  const mainnet = mainnetChecks();
  await contracts();

  const camp = chosen === undefined ? await findCamp(latest) : await loadCamp(chosen);
  if (camp === null || field(camp.keeper, "buy_rule") === undefined) {
    check(false, "a camp with a live keeper's pass to check", [
      chosen === undefined
        ? "none among the factory's camps; pass one with --camp C..."
        : `${chosen} has no keeper's pass`,
    ]);
  } else {
    if (chosen === undefined) {
      process.stdout.write(
        "\nSections 2-4 check the newest camp with a live pass for the hosted keeper's key; it can be a different visitor's camp on each run.\n",
      );
    }
    await owner(camp);
    const rules = await keeperRules(camp);
    await noWithdraw(camp, rules);
  }
  await history(camp?.id);
  mainnetSection(await mainnet);

  section("Not claimed (see docs/STATUS.md)");
  process.stdout.write(
    [
      "       sections 1-5 are testnet, where pUSTRY stands in for USTRY; section 6 is mainnet, where the",
      "       project tested the whole path with its own 1.43 USDC; unaudited",
      "",
    ].join("\n"),
  );
  const lines: string[] = [];
  if (failures > 0) lines.push(`${failures} check(s) failed`);
  if (unread > 0) lines.push(`${unread} check(s) could not be checked: no answer; ${RUN_AGAIN}`);
  process.stdout.write(`\n${lines.length === 0 ? "all checks passed" : lines.join("\n")}\n`);
  if (failures > 0 || unread > 0) process.exit(1);
}

const RUN_AGAIN = "run npm run proof again";

main().catch((err: unknown) => {
  if (isTransportError(err)) {
    const what =
      failures === 0 && unread === 0 ? "no claim was checked" : "the rest was not checked";
    process.stderr.write(`[NOT CHECKED] ${unreachable(chain.network.rpcUrl, what)}\n`);
    process.exit(1);
  }
  const message = err instanceof Error ? err.message : JSON.stringify(err);
  const hint = err instanceof RpcRefusedError ? `\n${RUN_AGAIN}` : "";
  process.stderr.write(`proof stopped: ${message}${hint}\n`);
  if (process.env.DEBUG && err instanceof Error && err.stack)
    process.stderr.write(`${err.stack}\n`);
  process.exit(1);
});
