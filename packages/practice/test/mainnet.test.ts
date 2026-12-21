/**
 * The mainnet service's parts without a network: its derived keys, what the
 * deployment record lets it do, and the fee account's limits.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "@bondfire/core";
import { describe, expect, it } from "vitest";

import { FeeGuard, chargedSince, feeState, type FeeReader } from "../src/fee-guard.ts";
import { serviceKeys } from "../src/mainnet-keys.ts";
import { appOpen, notBuying, readDeployment, xlmSetting } from "../src/mainnet-state.ts";

const XLM = 10_000_000n;
const A = Buffer.alloc(32, 1).toString("base64");
const B = Buffer.alloc(32, 2).toString("base64");

describe("serviceKeys", () => {
  it("gives the same two keys for the same secrets, whatever whitespace surrounds them", () => {
    const keys = serviceKeys(A, B);
    const again = serviceKeys(` ${A}\n`, B);
    expect(again.agentKeyHash).toBe(keys.agentKeyHash);
    expect(again.feePayer.publicKey()).toBe(keys.feePayer.publicKey());
    expect(keys.agent.publicKey).toHaveLength(1952);
    expect(keys.agentKeyHash).toBe(toHex(sha256(keys.agent.publicKey)));
  });

  it("never changes how the keys are made: another derivation would lose the deployed keys", () => {
    const keys = serviceKeys(A, B);
    expect(keys.agentKeyHash).toBe(
      "dc6762efc5235b1e357750339136248d1d126ef9da91176941222cd32ccc0b16",
    );
    expect(keys.feePayer.publicKey()).toBe(
      "GDSMPSM2WFX3ZGSLGN6PBJUWQVGX5VRBYCWQQQXK6V5NCTRIQD5I7YEH",
    );
  });

  it("ties each key to its own secret and purpose", () => {
    const keys = serviceKeys(A, B);
    const swapped = serviceKeys(B, A);
    expect(swapped.agentKeyHash).not.toBe(keys.agentKeyHash);
    expect(swapped.feePayer.publicKey()).not.toBe(keys.feePayer.publicKey());
  });

  it("refuses a short secret and one secret for both keys", () => {
    expect(() => serviceKeys("short", B)).toThrow("shorter");
    expect(() => serviceKeys(A, A)).toThrow("the same");
  });
});

describe("readDeployment", () => {
  const testnet = JSON.parse(
    readFileSync(new URL("../../../config/testnet.json", import.meta.url), "utf8"),
  ) as { agent: { publicKey: string; keyHash: string } };
  const root = (record: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "bondfire-mainnet-"));
    mkdirSync(join(dir, "config"));
    if (record !== null) {
      const text = typeof record === "string" ? record : JSON.stringify(record);
      writeFileSync(join(dir, "config", "mainnet.json"), text);
    }
    return pathToFileURL(`${dir}/`);
  };
  const complete = { ...testnet, network: "mainnet", status: "complete" };
  const state = (record: unknown, hash = testnet.agent.keyHash) =>
    readDeployment(hash, root(record)).state;

  it("is ready only for a complete record that names this service's agent key", () => {
    expect(state(complete)).toBe("ready");
    expect(state(complete, "00".repeat(32))).toBe("other_agent_key");
    expect(state(null)).toBe("none");
    expect(state({ ...complete, status: "partial" })).toBe("incomplete");
    expect(state({ ...complete, agent: undefined })).toBe("no_agent_key");
    expect(state({ ...complete, network: "testnet" })).toBe("unreadable");
    expect(state("{")).toBe("unreadable");
  });

  it("keeps the app open for owners when the agent key was replaced", () => {
    expect(appOpen("ready")).toBe(true);
    expect(appOpen("other_agent_key")).toBe(true);
    for (const s of ["none", "incomplete", "no_agent_key", "unreadable"] as const)
      expect(appOpen(s)).toBe(false);
  });

  it("buys only with a ready record, the switch on and the fee account in order", () => {
    expect(notBuying("ready", true, "ok")).toBeNull();
    expect(notBuying("ready", false, "ok")).toBe("switched_off");
    expect(notBuying("none", true, "ok")).toBe("deployment_none");
    expect(notBuying("ready", true, "below_floor")).toBe("fee_payer_below_floor");
    expect(notBuying("ready", true, null)).toBe("fee_payer_unreadable");
  });

  it("reads XLM settings exactly and refuses anything else", () => {
    expect(xlmSetting("X", undefined, 7n)).toBe(7n);
    expect(xlmSetting("X", "2.5", 7n)).toBe(25_000_000n);
    for (const bad of ["-1", "1e3", "ten", "1.12345678"])
      expect(() => xlmSetting("X", bad, 7n)).toThrow("X is not");
  });
});

describe("the fee account's limits", () => {
  const limits = { dailyCap: 10n * XLM, floor: 2n * XLM };

  it("allows a fee that fits under the cap and above the floor, to the stroop", () => {
    expect(feeState(limits, 6n * XLM, 0n, 4n * XLM)).toBe("ok");
    expect(feeState(limits, 6n * XLM, 0n, 4n * XLM + 1n)).toBe("below_floor");
    expect(feeState(limits, 50n * XLM, 6n * XLM, 4n * XLM)).toBe("ok");
    expect(feeState(limits, 50n * XLM, 6n * XLM, 4n * XLM + 1n)).toBe("daily_cap_reached");
    expect(feeState(limits, 2n * XLM, 0n, 0n)).toBe("below_floor");
    expect(feeState(limits, null, 0n, 0n)).toBe("no_account");
  });

  it("counts only the account's own fees of the last day, and says when it cannot tell", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 22, h)).toISOString();
    const records = [
      { hash: "a", fee_account: "G1", fee_charged: "300", created_at: at(20) },
      { hash: "b", fee_account: "G2", fee_charged: "9999", created_at: at(19) },
      { hash: "c", fee_account: "G1", fee_charged: 200, created_at: at(12) },
      { hash: "d", fee_account: "G1", fee_charged: "100", created_at: at(1) },
    ];
    const since = Date.parse(at(6));
    const day = { sum: 500n, hashes: new Set(["a", "c"]) };
    expect(chargedSince(records, "G1", since, false)).toEqual(day);
    expect(chargedSince(records.slice(0, 3), "G1", since, false)).toBeNull();
    expect(chargedSince(records.slice(0, 3), "G1", since, true)).toEqual(day);
  });

  const charged = (sum = 0n, ...hashes: string[]) => ({ sum, hashes: new Set(hashes) });
  const reader = (over: Partial<FeeReader> = {}): FeeReader => ({
    balance: () => Promise.resolve(100n * XLM),
    chargedSince: () => Promise.resolve(charged()),
    ...over,
  });

  it("counts a fee Horizon does not list yet on top of the listed ones", async () => {
    let listed = charged(6n * XLM, "before the restart");
    const guard = new FeeGuard(
      limits,
      reader({ chargedSince: () => Promise.resolve(listed) }),
      () => 0,
    );
    await guard.allow(3n * XLM, "a");
    await expect(guard.allow(3n * XLM, "b")).rejects.toThrow("daily_cap_reached");
    // Horizon lists it with the lower fee it was really charged.
    listed = charged(7n * XLM, "before the restart", "a");
    expect((await guard.status()).spent).toBe(7n * XLM);
    await guard.allow(3n * XLM, "b");
  });

  it("forgets an allowed transaction that never landed after an hour", async () => {
    let now = 0;
    const guard = new FeeGuard(limits, reader(), () => now);
    await guard.allow(8n * XLM, "a");
    now += 3600 * 1000 - 1;
    await expect(guard.allow(8n * XLM, "b")).rejects.toThrow("daily_cap_reached");
    now += 1;
    await guard.allow(8n * XLM, "b");
  });

  it("allows nothing when the chain cannot be read", async () => {
    const down = new FeeGuard(limits, reader({ balance: () => Promise.reject(new Error("x")) }));
    await expect(down.allow(1n, "a")).rejects.toThrow("unreadable");
    const unknown = new FeeGuard(limits, reader({ chargedSince: () => Promise.resolve(null) }));
    expect((await unknown.status()).state).toBe("unreadable");
  });
});
