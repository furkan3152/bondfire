/** Unit tests of `deploy.ts testnet --replace-guard`: the command line and the record. No network. */
import { describe, expect, it } from "vitest";

import {
  USAGE,
  parseDeployArgs,
  replaceProblem,
  withNewGuard,
  type TestnetRecord,
} from "./deploy.ts";

const sums = {
  bondfire_verifier_ml_dsa_65: "a1",
  bondfire_verifier_lms: "a2",
  bondfire_swap_guard: "new",
  multisig_spending_limit_policy_example: "a3",
  bondfire_vault: "a4",
  bondfire_factory: "a5",
  bondfire_practice_token: "a6",
};
const record = {
  wasm: { ...sums, bondfire_swap_guard: "old" },
  contracts: {
    factory: "F1",
    mldsaVerifier: "V1",
    lmsVerifier: "V2",
    swapGuard: "G1",
    spendingLimit: "S1",
  },
  assets: { usdc: "U", ustry: "B" },
  pool: { address: "P", usdcIdx: 0, ustryIdx: 1 },
  maxWeeklyLimit: "1000000000",
  agent: { keyHash: "k" },
} satisfies TestnetRecord & { agent: unknown };
const next = { at: "now", by: "G", factory: "F2", swapGuard: "G2", swapGuardWasm: "new" };

describe("--replace-guard", () => {
  it("is for testnet only", () => {
    expect(parseDeployArgs(["testnet", "--replace-guard"])).toEqual({
      network: "testnet",
      replaceGuard: true,
    });
    for (const argv of [["--replace-guard"], ["--network", "mainnet", "--replace-guard"]]) {
      expect(() => parseDeployArgs(argv), argv.join(" ")).toThrow(USAGE);
    }
  });

  it("refuses when another wasm changed or the guard did not", () => {
    expect(replaceProblem(record, sums)).toBeNull();
    expect(replaceProblem(record, { ...sums, bondfire_vault: "b" })).toMatch(/bondfire_vault/);
    expect(replaceProblem({ ...record, wasm: sums }, sums)).toMatch(/already runs/);
  });

  it("names the new guard and factory, keeps the rest and lists the old two", () => {
    const old = { at: "now", by: "G", factory: "F1", swapGuard: "G1", swapGuardWasm: "old" };
    expect(withNewGuard(record, next)).toEqual({
      ...record,
      wasm: sums,
      contracts: { ...record.contracts, factory: "F2", swapGuard: "G2" },
      replaced: [old],
    });
    const again = withNewGuard(withNewGuard(record, next), { ...next, factory: "F3" });
    expect(again.replaced?.map((r) => r.factory)).toEqual(["F1", "F2"]);
  });
});
