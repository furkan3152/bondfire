/**
 * Unit tests of the pure parts of the mainnet deployment scripts: command
 * line routing, the wasm checksum gate, the contract address prediction
 * and the stellar.toml reader. No network.
 *
 *   npx vitest run scripts
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Networks } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { contractAddress, feeRefusal } from "./deploy-mainnet.ts";
import { USAGE, parseDeployArgs } from "./deploy.ts";
import { tomlCurrencies } from "./mainnet-check.ts";
import { MAINNET_WASM } from "./mainnet-estimate.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const ROOT = new URL("..", import.meta.url).pathname;

describe("parseDeployArgs", () => {
  it("routes testnet by positional or flag", () => {
    expect(parseDeployArgs(["testnet"])).toEqual({ network: "testnet" });
    expect(parseDeployArgs(["--network", "testnet"])).toEqual({ network: "testnet" });
  });

  it("routes a mainnet dry run and a confirmed mainnet deploy", () => {
    expect(parseDeployArgs(["--network", "mainnet", "--deployer", "GABC"])).toEqual({
      network: "mainnet",
      options: { confirm: false, deployer: "GABC", agentPublicKeyFile: undefined },
    });
    expect(
      parseDeployArgs(["--network", "mainnet", "--confirm", "--agent-public-key", "a.pub"]),
    ).toEqual({
      network: "mainnet",
      options: { confirm: true, deployer: undefined, agentPublicKeyFile: "a.pub" },
    });
  });

  it("refuses mainnet without the flag, extra positionals and mainnet flags on testnet", () => {
    for (const argv of [
      [],
      ["mainnet"],
      ["mainnet", "--confirm"],
      ["--network", "mainnet", "extra"],
      ["--network", "testnet", "--confirm"],
      ["testnet", "--deployer", "GABC"],
      ["testnet", "--agent-public-key", "a.pub"],
      ["--network", "testnet", "testnet"],
      ["--network", "public"],
    ]) {
      expect(() => parseDeployArgs(argv), argv.join(" ")).toThrow(USAGE);
    }
  });

  it("refuses unknown flags", () => {
    expect(() => parseDeployArgs(["--network", "mainnet", "--yes"])).toThrow();
  });
});

describe("wasm checksums", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  /** A copy of `wasm/` with one release wasm and the committed SHA256SUMS. */
  function copyOf(name: string): string {
    dir = mkdtempSync(join(tmpdir(), "bondfire-wasm-"));
    mkdirSync(join(dir, "wasm"));
    copyFileSync(join(ROOT, "wasm", "SHA256SUMS"), join(dir, "wasm", "SHA256SUMS"));
    copyFileSync(join(ROOT, "wasm", `${name}.wasm`), join(dir, "wasm", `${name}.wasm`));
    return dir;
  }

  it("lists a sum for every wasm the mainnet deployment uploads", () => {
    const sums = readWasmSums();
    for (const name of MAINNET_WASM) expect(sums[name]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns the committed release wasm whose SHA-256 matches", () => {
    const wasm = checkedWasm(MAINNET_WASM);
    for (const name of MAINNET_WASM) {
      const bytes = wasm.get(name);
      expect(bytes).toBeDefined();
      expect(
        createHash("sha256")
          .update(bytes ?? new Uint8Array())
          .digest("hex"),
      ).toBe(readWasmSums()[name]);
    }
  });

  it("refuses a wasm file changed by one byte", () => {
    const root = copyOf("bondfire_factory");
    const file = join(root, "wasm", "bondfire_factory.wasm");
    const bytes = checkedWasm(["bondfire_factory"], root).get("bondfire_factory");
    if (bytes === undefined) throw new Error("no wasm");
    const tampered = new Uint8Array(bytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    writeFileSync(file, tampered);
    expect(() => checkedWasm(["bondfire_factory"], root)).toThrow(/has SHA-256 [0-9a-f]{64}/);
  });

  it("refuses a wasm without an entry in SHA256SUMS", () => {
    const root = copyOf("bondfire_factory");
    writeFileSync(join(root, "wasm", "SHA256SUMS"), "");
    expect(() => checkedWasm(["bondfire_factory"], root)).toThrow(/no entry for/);
  });
});

describe("contractAddress", () => {
  const seedOf = (s: string) => createHash("sha256").update(s).digest();
  const deployer = "GC3CD7L33C3DF6T5JMZ44H75BNLDPDAXAJ4XQYNTMXSM6JP7IXGDFP2E";

  it("equals the address a testnet simulation of createCustomContract returned", () => {
    // Simulated on testnet on 20 Dec 2026: deployer above, salt below, swap guard wasm.
    expect(contractAddress(Networks.TESTNET, deployer, seedOf("bondfire mainnet factory"))).toBe(
      "CDNF42ACVXUNLIHLIXSL2IGWSOJGIOZ2NZBYMTN6CVA2L3XO6GWH42OK",
    );
  });

  it("depends on the network and the salt", () => {
    const salt = seedOf("bondfire mainnet factory");
    const testnet = contractAddress(Networks.TESTNET, deployer, salt);
    expect(contractAddress(Networks.PUBLIC, deployer, salt)).not.toBe(testnet);
    expect(contractAddress(Networks.TESTNET, deployer, seedOf("other"))).not.toBe(testnet);
  });
});

describe("tomlCurrencies", () => {
  it("reads code and issuer of each [[CURRENCIES]] entry and stops at the next table", () => {
    const toml = [
      'VERSION = "2.0.0"',
      'ACCOUNTS = ["GAAA"]',
      "",
      "[DOCUMENTATION]",
      'ORG_NAME = "Example"',
      "",
      "[[CURRENCIES]]",
      'code = "USDC"',
      'issuer = "GA5Z"',
      "display_decimals = 2",
      "",
      "[[CURRENCIES]]",
      '  code = "EURC"',
      '  issuer = "GDHU"',
      "",
      "[[CURRENCIES]]",
      'code = "NOISSUER"',
      "",
      "[[VALIDATORS]]",
      'issuer = "GZZZ"',
    ].join("\n");
    expect(tomlCurrencies(toml)).toEqual(["USDC:GA5Z", "EURC:GDHU"]);
  });

  it("returns nothing for a toml without currencies", () => {
    expect(tomlCurrencies('VERSION = "2.0.0"\n[DOCUMENTATION]\nORG_NAME = "x"\n')).toEqual([]);
  });
});

describe("feeRefusal", () => {
  it("lets a fee up to 25% over its estimate line through and refuses more", () => {
    expect(feeRefusal("upload x", 125n, 100n)).toBeNull();
    expect(feeRefusal("upload x", 90n, 100n)).toBeNull();
    expect(feeRefusal("upload x", 126n, 100n)).toMatch(/^upload x: .*nothing was signed/);
  });

  it("lets an instantiation through up to its floor, and refuses only above both", () => {
    // A line of 0.0319 XLM (a scaled testnet simulation) and the 0.5 XLM floor.
    expect(feeRefusal("instantiate f", 2_000_000n, 319_000n, 5_000_000n)).toBeNull();
    expect(feeRefusal("instantiate f", 5_000_000n, 319_000n, 5_000_000n)).toBeNull();
    expect(feeRefusal("instantiate f", 5_000_001n, 319_000n, 5_000_000n)).toMatch(
      /^instantiate f: .*and above 0\.5.*nothing was signed/,
    );
  });
});
