/**
 * Unit tests of the pure parts of `scripts/extend-ttl.ts`: the command
 * line, which entries are kept alive and when an entry is extended. No
 * network.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_LEDGERS,
  ExtendUsageError,
  TOP_UP_SLACK,
  failureLine,
  parseExtendArgs,
  plan,
  targets,
} from "./extend-ttl.ts";

const testnet = JSON.parse(
  readFileSync(new URL("../config/testnet.json", import.meta.url), "utf8"),
) as Parameters<typeof targets>[1];

describe("parseExtendArgs", () => {
  it("defaults to testnet, sending", () => {
    expect(parseExtendArgs([])).toEqual({
      network: "testnet",
      ledgers: DEFAULT_LEDGERS,
      confirm: false,
    });
  });

  it("takes mainnet as a dry run unless --confirm", () => {
    expect(parseExtendArgs(["--network", "mainnet"]).confirm).toBe(false);
    expect(parseExtendArgs(["--network", "mainnet", "--confirm"]).confirm).toBe(true);
  });

  it("refuses --confirm on testnet, unknown options, --help and a bad --ledgers", () => {
    for (const argv of [
      ["--confirm"],
      ["--wat"],
      ["--help"],
      ["--network", "futurenet"],
      ["--ledgers", "12.5"],
      ["--ledgers", "1000"],
      ["--ledgers", "9000000"],
    ]) {
      expect(() => parseExtendArgs(argv)).toThrow(ExtendUsageError);
    }
  });
});

describe("failureLine", () => {
  it("prints one plain line when the network cannot be reached", () => {
    const offline = new TypeError("fetch failed");
    expect(failureLine(offline, "testnet")).toBe(
      "could not reach soroban-testnet.stellar.org: the run stopped; an extension printed above with a link has landed. Check your network or proxy and run it again.",
    );
  });

  it("names the script and the reason for any other failure", () => {
    expect(failureLine(new Error("not found on testnet: code x"), "testnet")).toBe(
      "extend-ttl: not found on testnet: code x",
    );
  });
});

describe("targets", () => {
  it("lists every testnet code entry and shared instance, and the practice token", () => {
    const labels = targets("testnet", testnet).map((t) => t.label);
    expect(labels).toHaveLength(Object.keys(testnet.wasm).length + 6);
    expect(labels).toContain("code bondfire_swap_guard");
    expect(labels).toContain("instance swapGuard");
    expect(labels).toContain("instance pUSTRY");
  });

  it("leaves the asset out on mainnet, where it belongs to its issuer", () => {
    const labels = targets("mainnet", testnet).map((t) => t.label);
    expect(labels).not.toContain("instance pUSTRY");
  });
});

describe("plan", () => {
  const latest = 6_000_000;
  it("keeps an entry that lives past the target less a week", () => {
    expect(plan(latest + DEFAULT_LEDGERS - TOP_UP_SLACK, latest, DEFAULT_LEDGERS)).toBe("keep");
  });
  it("extends an entry that ends sooner", () => {
    expect(plan(latest + DEFAULT_LEDGERS - TOP_UP_SLACK - 1, latest, DEFAULT_LEDGERS)).toBe(
      "extend",
    );
    expect(plan(latest, latest, DEFAULT_LEDGERS)).toBe("extend");
  });
  it("restores an archived entry and reports a missing one", () => {
    expect(plan(latest - 1, latest, DEFAULT_LEDGERS)).toBe("restore");
    expect(plan(null, latest, DEFAULT_LEDGERS)).toBe("missing");
  });
});
