/**
 * The keeper's off-chain halves of the pass's edges: a pass that has
 * ended, one that is not in force yet, another agent's pass, and a price
 * above the owner's ceiling. The contracts refuse each of these too (Rust
 * tests `agent_rule_expired_fails`, `agent_buy_before_not_before_fails`,
 * `agent_min_out_below_floor_fails`); here the keeper must skip them before
 * it signs anything.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { UNIT } from "../src/constants.ts";
import { previewDecision, runKeeper } from "../src/keeper.ts";
import { readCamp } from "../src/reader.ts";
import {
  LEDGER,
  cfg,
  chainDouble,
  contractId,
  keeperOptions,
  recordingFeePayer,
  scriptedModel,
} from "./ledger-double.ts";

const CAMP = contractId("camp-eligibility");

/** The ledger double with the given reads replaced; `keeper`, `rule` and `config` field by field. */
function doubleWith(over: {
  keeper?: Partial<Record<string, unknown>> | null;
  rule?: Partial<Record<string, unknown>> | null;
  config?: Partial<Record<string, unknown>>;
  isVault?: boolean;
  estimate?: (amount: bigint) => bigint;
}) {
  const double = chainDouble({ [CAMP]: { fuel: 50n * UNIT, weeklyLimit: 100n * UNIT } });
  const base = double.chain.read.bind(double.chain);
  const read = async (contract: string, method: string, args: xdr.ScVal[] = []) => {
    if (method === "keeper" || method === "rule" || method === "config") {
      const change = over[method];
      if (change === null) return null;
      return { ...((await base(contract, method, args)) as object), ...change };
    }
    if (method === "is_vault" && over.isVault !== undefined) return over.isVault;
    if (method === "estimate_swap" && over.estimate !== undefined) {
      return over.estimate(scValToNative(args[2] as xdr.ScVal) as bigint);
    }
    return base(contract, method, args);
  };
  Object.assign(double.chain, { read });
  return double;
}

describe("keeper eligibility", () => {
  it("skips a pass at or after its valid_until", async () => {
    const d = doubleWith({ keeper: { valid_until: LEDGER } });
    expect(await readCamp(d.chain, cfg, CAMP, LEDGER)).toEqual({ camp: CAMP, skip: "expired" });
    const live = doubleWith({ keeper: { valid_until: LEDGER + 1 } });
    expect("skip" in (await readCamp(live.chain, cfg, CAMP, LEDGER))).toBe(false);
  });

  it("skips a pass before the swap guard's not_before, or without a guard rule", async () => {
    const early = doubleWith({ rule: { not_before: LEDGER + 1 } });
    expect(await readCamp(early.chain, cfg, CAMP, LEDGER)).toEqual({
      camp: CAMP,
      skip: "not_yet_valid",
    });
    const none = doubleWith({ rule: null });
    expect(await readCamp(none.chain, cfg, CAMP, LEDGER)).toEqual({
      camp: CAMP,
      skip: "not_yet_valid",
    });
    const due = doubleWith({ rule: { not_before: LEDGER } });
    expect("skip" in (await readCamp(due.chain, cfg, CAMP, LEDGER))).toBe(false);
  });

  it("skips a pass granted to another agent key, and a camp with no pass", async () => {
    const other = doubleWith({
      keeper: { agent_key_hash: sha256(new Uint8Array(32).fill(1)) },
    });
    expect(await readCamp(other.chain, cfg, CAMP, LEDGER)).toEqual({
      camp: CAMP,
      skip: "other_agent",
    });
    const none = doubleWith({ keeper: null });
    expect(await readCamp(none.chain, cfg, CAMP, LEDGER)).toEqual({
      camp: CAMP,
      skip: "no_keeper",
    });
  });

  it("refuses a camp that differs from the deployment record, and signs nothing", async () => {
    const other = contractId("someone else's");
    const fakes: Parameters<typeof doubleWith>[0][] = [
      { isVault: false },
      { config: { spending_limit: other } },
      { config: { swap_guard: other } },
      { config: { pool: other } },
      { config: { usdc: other } },
      { config: { ustry: other } },
      { config: { usdc_idx: 1 } },
      { config: { ustry_idx: 0 } },
      { rule: { pool: other } },
      { rule: { usdc: other } },
      { rule: { usdc_idx: 1 } },
      { rule: { ustry_idx: 0 } },
      { rule: { per_buy_max: 101n * UNIT } },
      { rule: { max_price: 12_000_001n } },
    ];
    for (const fake of fakes) {
      const payer = recordingFeePayer();
      const outcomes = await runKeeper(keeperOptions(doubleWith(fake), payer, null, [CAMP]));
      expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "camp_mismatch" }]);
      expect(payer.calls).toHaveLength(0);
    }
  });

  it("skips a camp whose quote is above the owner's ceiling, and signs nothing", async () => {
    // At 1.25 USDC per USTRY the quote is above the pass's 1.2 ceiling: out < guard floor.
    const d = doubleWith({ estimate: (amount) => (amount * 4n) / 5n });
    const payer = recordingFeePayer();
    const o = { ...keeperOptions(d, payer, null, [CAMP]), ruleNow: true };
    const outcomes = await runKeeper(o);
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "price_above_cap" }]);
    expect(payer.calls).toHaveLength(0);
    expect(await previewDecision(o, CAMP)).toEqual({
      camp: CAMP,
      result: "skipped",
      reason: "price_above_cap",
    });
  });

  it("previews a decision on testnet only", async () => {
    const o = keeperOptions(doubleWith({}), recordingFeePayer(), null, [CAMP]);
    await expect(
      previewDecision({ ...o, cfg: { ...cfg, network: "mainnet" } }, CAMP),
    ).rejects.toThrow("testnet only");
  });

  it("buys at a price just under the ceiling", async () => {
    // 1.19 USDC per USTRY, under the 1.2 ceiling.
    const d = doubleWith({ estimate: (amount) => (amount * 100n) / 119n });
    const payer = recordingFeePayer();
    const outcomes = await runKeeper({
      ...keeperOptions(d, payer, null, [CAMP]),
      ruleNow: true,
    });
    expect(outcomes[0]?.result).toBe("bought");
    expect(payer.calls).toHaveLength(1);
  });

  it("buys by the rule when the NAV feed cannot be read, and records no NAV", async () => {
    const alerts: string[] = [];
    const outcomes = await runKeeper({
      ...keeperOptions(doubleWith({}), recordingFeePayer(), null, [CAMP]),
      reference: () => Promise.reject(new Error("no feed")),
      alert: (event) => alerts.push(event),
    });
    const [first] = outcomes;
    if (first?.result !== "bought") throw new Error(`not bought: ${first?.result ?? "nothing"}`);
    expect(first.record.record.inputs).toMatchObject({ nav: null, nav_age_seconds: null });
    expect(alerts).toEqual(["nav_unreadable"]);
  });

  it("does not ask the model without a reference price", async () => {
    const { client, requests } = scriptedModel(() => new Error("must not be asked"));
    const outcomes = await runKeeper({
      ...keeperOptions(doubleWith({}), recordingFeePayer(), client, [CAMP]),
      reference: () => Promise.reject(new Error("no feed")),
    });
    expect(outcomes).toEqual([{ camp: CAMP, result: "skipped", reason: "rpc_error" }]);
    expect(requests).toHaveLength(0);
  });
});
