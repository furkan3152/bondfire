/**
 * Unit tests of what `scripts/proof.ts` compares: the owner rule, the
 * mainnet transactions on record, a deployment, and which errors mean that
 * nothing was learned. No network.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { RpcRefusedError } from "../packages/core/src/chain.ts";
import { fromHex } from "../packages/core/src/hex.ts";
import { compareDeployment, type DeploymentRecord, type OnChain } from "./deployment.ts";
import {
  NoAnswerError,
  isMainnetBuy,
  isMainnetPass,
  isMainnetTakeOut,
  isNoAnswer,
  ownerRuleNeedsBoth,
  type MainnetNames,
  type Recorded,
} from "./onchain.ts";
import { MAINNET_RECORDED as FACTS, RECORDED } from "./recorded.ts";
import { readWasmSums } from "./wasm-sums.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const main = JSON.parse(read("../config/mainnet.json")) as DeploymentRecord & MainnetNames;
const { mldsaVerifier, lmsVerifier } = main.contracts;
const PAYER = "GCCC65WWCOW5DNDETJI4WSKGELEVDTAD5Y66MKNDONRJTZVWDQTHEHNU";

const owners = [
  { verifier: lmsVerifier, key: "aa" },
  { verifier: mldsaVerifier, key: "bb" },
];
const USDC = { asset_code: "USDC", asset_issuer: main.assets.usdcIssuer };
const USTRY = { asset_code: "USTRY", asset_issuer: main.assets.ustryIssuer };

/** The three mainnet transactions as `decodeRecorded` returns them. */
function record(over: Partial<Recorded>): Recorded {
  return {
    tx: {
      successful: true,
      ledger: 66_130_412,
      created_at: "2026-12-22T12:44:18Z",
      source_account: PAYER,
      fee_charged: "1",
      envelope_xdr: "",
    },
    signed: [],
    contract: FACTS.camp,
    method: "grant_keeper",
    args: [fromHex(main.agent.keyHash)],
    account: FACTS.camp,
    ruleIds: [0],
    signers: owners,
    balances: [],
    ...over,
  };
}
const pass = record({});
const buy = record({
  contract: main.pool.address,
  method: "swap",
  args: [FACTS.camp, 1, 0, FACTS.usdc, 13_112_053n],
  ruleIds: [1, 2],
  signers: [{ verifier: mldsaVerifier, key: main.agent.keyHash }],
  balances: [
    { ...USDC, from: FACTS.camp, to: main.pool.address, amount: "1.4314710" },
    { ...USTRY, from: main.pool.address, to: FACTS.camp, amount: "1.3177943" },
  ],
});
const takeOut = record({
  contract: main.assets.ustry,
  method: "transfer",
  args: [FACTS.camp, PAYER, FACTS.ustry],
  balances: [{ ...USTRY, from: FACTS.camp, to: PAYER, amount: "1.3177943" }],
});
const failed = (r: Recorded): Recorded => ({ ...r, tx: { ...r.tx, successful: false } });

describe("the mainnet transactions on record", () => {
  it("accepts the three as they happened", () => {
    expect(isMainnetPass(pass, main, FACTS)).toBe(true);
    expect(isMainnetBuy(buy, main, FACTS)).toBe(true);
    expect(isMainnetTakeOut(takeOut, main, FACTS)).toBe(true);
  });

  it("refuses a failed transaction", () => {
    expect(isMainnetPass(failed(pass), main, FACTS)).toBe(false);
    expect(isMainnetBuy(failed(buy), main, FACTS)).toBe(false);
    expect(isMainnetTakeOut(failed(takeOut), main, FACTS)).toBe(false);
  });

  it("refuses an owner action without both owner keys, or without a camp signature", () => {
    for (const over of [
      { signers: owners.slice(0, 1) },
      { signers: [...owners.slice(0, 1), ...owners.slice(0, 1)] },
      { ruleIds: [1] },
      { ruleIds: [] },
      { account: "" },
    ]) {
      expect(isMainnetPass({ ...pass, ...over }, main, FACTS)).toBe(false);
      expect(isMainnetTakeOut({ ...takeOut, ...over }, main, FACTS)).toBe(false);
    }
  });

  it("refuses a pass for another key", () => {
    expect(isMainnetPass({ ...pass, args: [new Uint8Array(32)] }, main, FACTS)).toBe(false);
  });

  it("refuses a buy signed by another key, or by the owner's keys too", () => {
    const other = [{ verifier: mldsaVerifier, key: "00" }];
    expect(isMainnetBuy({ ...buy, signers: other }, main, FACTS)).toBe(false);
    expect(isMainnetBuy({ ...buy, signers: [...buy.signers, ...owners] }, main, FACTS)).toBe(false);
  });

  it("refuses other amounts, another receiver and another issuer's asset", () => {
    const [usdc, ustry] = buy.balances;
    if (usdc === undefined || ustry === undefined) throw new Error("no balances");
    for (const balances of [
      [],
      [usdc],
      [usdc, { ...ustry, amount: "1.3177942" }],
      [usdc, { ...ustry, to: PAYER }],
      [usdc, { ...ustry, asset_issuer: PAYER }],
    ]) {
      expect(isMainnetBuy({ ...buy, balances }, main, FACTS)).toBe(false);
    }
    const args = [FACTS.camp, PAYER, FACTS.ustry - 1n];
    expect(isMainnetTakeOut({ ...takeOut, args }, main, FACTS)).toBe(false);
  });
});

describe("the recorded hashes", () => {
  it("are the ones docs/DEPLOYMENTS.md lists", () => {
    const docs = read("../docs/DEPLOYMENTS.md");
    const { plan, ...single } = RECORDED;
    const mainnet = [FACTS.camp, FACTS.pass, FACTS.buy, FACTS.takeOut];
    for (const id of [...Object.values(single), ...Object.values(plan), ...mainnet]) {
      expect(docs).toContain(id);
    }
  });
});

describe("ownerRuleNeedsBoth", () => {
  const signer = (verifier: string) => ["External", verifier, new Uint8Array(32)];
  const rule = {
    context_type: ["Default"],
    policies: [],
    valid_until: null,
    signers: [signer(mldsaVerifier), signer(lmsVerifier)],
  };

  it("accepts exactly the two owner signers with no policy and no expiry", () => {
    expect(ownerRuleNeedsBoth(rule, main.contracts)).toBe(true);
  });

  it("refuses anything weaker, and a rule that was not read", () => {
    for (const other of [
      { ...rule, signers: [signer(mldsaVerifier)] },
      { ...rule, signers: [signer(mldsaVerifier), signer(mldsaVerifier)] },
      { ...rule, signers: [...rule.signers, signer(lmsVerifier)] },
      { ...rule, signers: [signer(mldsaVerifier), ["Delegated", PAYER]] },
      { ...rule, policies: [main.pool.address] },
      { ...rule, valid_until: 5 },
      { ...rule, context_type: ["CallContract", main.assets.usdc] },
      undefined,
    ]) {
      expect(ownerRuleNeedsBoth(other, main.contracts)).toBe(false);
    }
  });
});

describe("compareDeployment", () => {
  const sums = readWasmSums();
  const c = main.contracts;
  const good = (): OnChain => ({
    wasm: new Map([
      [c["factory"] ?? "", sums["bondfire_factory"] ?? ""],
      [mldsaVerifier, sums["bondfire_verifier_ml_dsa_65"] ?? ""],
      [lmsVerifier, sums["bondfire_verifier_lms"] ?? ""],
      [c["swapGuard"] ?? "", sums["bondfire_swap_guard"] ?? ""],
      [c["spendingLimit"] ?? "", sums["multisig_spending_limit_policy_example"] ?? ""],
      [main.pool.address, main.pool.wasmHash],
    ]),
    vaultHash: sums["bondfire_vault"] ?? "",
    factoryConfig: {
      mldsa_verifier: mldsaVerifier,
      lms_verifier: lmsVerifier,
      spending_limit: c["spendingLimit"],
      swap_guard: c["swapGuard"],
      pool: main.pool.address,
      usdc: main.assets.usdc,
      ustry: main.assets.ustry,
      usdc_idx: main.pool.usdcIdx,
      ustry_idx: main.pool.ustryIdx,
    },
  });
  const wrong = (onChain: OnChain, wasm = sums) =>
    compareDeployment("mainnet", main, wasm, onChain).filter((l) => !l.ok);

  it("passes a deployment that matches the repository", () => {
    expect(wrong(good())).toEqual([]);
  });

  it("names each value that differs, is missing on chain, or is unknown to the build", () => {
    const other = good();
    other.wasm.set(lmsVerifier, "00");
    other.wasm.set(main.pool.address, "11");
    other.wasm.delete(mldsaVerifier);
    other.vaultHash = "22";
    other.factoryConfig["swap_guard"] = PAYER;
    expect(wrong(other).map((l) => l.about)).toEqual([
      "wasm",
      "wasm",
      "pool",
      "factory",
      "factory",
    ]);
    const without = Object.fromEntries(
      Object.entries(sums).filter(([name]) => name !== "bondfire_factory"),
    );
    expect(wrong(good(), without).map((l) => l.line)).toEqual([
      "factory: missing from the config or SHA256SUMS",
    ]);
  });
});

describe("isNoAnswer", () => {
  it("is true when a server was not reached, refused or answered with an HTTP error", () => {
    for (const error of [
      new NoAnswerError("no answer within 20 s"),
      new RpcRefusedError("getLedgerEntries", { code: -32001 }),
      new TypeError("fetch failed"),
      Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
      Object.assign(new Error("Request failed"), { response: { status: 403 } }),
    ]) {
      expect(isNoAnswer(error)).toBe(true);
    }
  });

  it("is false for an answer that contradicts a claim", () => {
    expect(isNoAnswer(new Error("horizon.stellar.org has no record of /transactions/00"))).toBe(
      false,
    );
    expect(isNoAnswer("text")).toBe(false);
  });
});
