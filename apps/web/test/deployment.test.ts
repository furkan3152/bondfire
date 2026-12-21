/** The record a web build takes: a mainnet build stops in one line without a complete one. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { loadDeployment, recordProblem } from "../deployment.ts";

type Json = Record<string, Record<string, unknown>>;
const testnet = JSON.parse(
  readFileSync(new URL("../../../config/testnet.json", import.meta.url), "utf8"),
) as Json;
const mainnet = {
  ...testnet,
  network: "mainnet",
  status: "complete",
  deployer: "GDEPLOYER",
  deployedAt: "2026-12-22T00:00:00.000Z",
  transactions: {},
  contracts: { ...testnet["contracts"], factory: "CMAINNETFACTORY" },
  assets: { ...testnet["assets"], ustryIssuer: "GISSUER" },
};

describe("loadDeployment", () => {
  const root = (text?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "bondfire-web-"));
    mkdirSync(join(dir, "config"));
    writeFileSync(join(dir, "config", "testnet.json"), JSON.stringify(testnet));
    if (text !== undefined) writeFileSync(join(dir, "config", "mainnet.json"), text);
    return dir;
  };

  it("takes the committed testnet record", () => {
    expect(recordProblem("testnet", testnet)).toBeNull();
  });

  it("takes a complete mainnet record", () => {
    expect(loadDeployment("mainnet", root(JSON.stringify(mainnet)))).toEqual(
      JSON.parse(JSON.stringify(mainnet)),
    );
  });

  it("refuses a missing, unreadable or partial mainnet record, each in one line", () => {
    const refusals: [string | undefined, string][] = [
      [undefined, "no config/mainnet.json"],
      ["{", "is not readable JSON"],
      [JSON.stringify({ ...mainnet, status: "partial" }), 'status "partial"'],
      [JSON.stringify({ ...mainnet, network: "testnet" }), "is for testnet"],
      [JSON.stringify({ ...mainnet, agent: undefined }), "no agent key"],
      [JSON.stringify({ ...mainnet, assets: testnet["assets"] }), "no assets.ustryIssuer"],
      [JSON.stringify({ ...mainnet, status: "check-only" }), 'status "check-only"'],
      [JSON.stringify({ ...mainnet, deployer: undefined }), "no deployer"],
      [JSON.stringify({ ...mainnet, deployedAt: undefined }), "no deployedAt"],
      [JSON.stringify({ ...mainnet, transactions: undefined }), "no transactions"],
      [JSON.stringify({ ...mainnet, contracts: testnet["contracts"] }), "the testnet factory"],
      [
        JSON.stringify({ ...mainnet, agent: { ...testnet["agent"], keyHash: "00" } }),
        "does not match its hash",
      ],
    ];
    for (const [text, why] of refusals) {
      expect(() => loadDeployment("mainnet", root(text))).toThrow(why);
      expect(() => loadDeployment("mainnet", root(text))).toThrow(/^[^\n]+$/);
    }
  });

  it("takes another record for a testnet rehearsal, and on mainnet only a check-only one", () => {
    const other = join(root(), "rehearsal.json");
    writeFileSync(other, JSON.stringify(testnet));
    expect(loadDeployment("testnet", "/nowhere", other)).toEqual(testnet);
    writeFileSync(other, JSON.stringify(mainnet));
    expect(() => loadDeployment("mainnet", "/nowhere", other)).toThrow('not "check-only"');
    const standIn = {
      ...testnet,
      ...{ network: "mainnet", assets: mainnet.assets },
      status: "check-only",
    };
    writeFileSync(other, JSON.stringify(standIn));
    expect(loadDeployment("mainnet", "/nowhere", other)).toEqual(standIn);
  });
});
