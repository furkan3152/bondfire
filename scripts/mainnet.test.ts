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
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { contractAddress, feeRefusal, stepBounds } from "./deploy-steps.ts";
import { NEEDS_AGENT, USAGE, parseDeployArgs } from "./deploy.ts";
import { tomlCurrencies } from "./mainnet-check.ts";
import {
  FALLBACK_INSTANTIATION,
  MAINNET_WASM,
  instantiationBound,
  campLines,
  rentFeePerKb,
} from "./mainnet-estimate.ts";
import { OWNER_RENT } from "../packages/core/src/entry/funding.ts";
import { USAGE as RETURN_USAGE, parseReturnArgs } from "./return-xlm.ts";
import { checkedWasm, readWasmSums } from "./wasm-sums.ts";

const ROOT = new URL("..", import.meta.url).pathname;
/** What the app asks for on mainnet for the deploy and the first pass: the maximum fees. */
const OWNER_FEES = [OWNER_RENT.mainnet.deploy, OWNER_RENT.mainnet.grant];

describe("parseDeployArgs", () => {
  it("routes testnet by positional or flag", () => {
    expect(parseDeployArgs(["testnet"])).toEqual({ network: "testnet" });
    expect(parseDeployArgs(["--network", "testnet"])).toEqual({ network: "testnet" });
  });

  it("routes a mainnet dry run and a confirmed mainnet deploy", () => {
    expect(parseDeployArgs(["--network", "mainnet", "--deployer", "GABC"])).toEqual({
      network: "mainnet",
      options: {
        confirm: false,
        deployer: "GABC",
        agentPublicKeyFile: undefined,
        rpcUrl: undefined,
      },
    });
    expect(
      parseDeployArgs(["--network", "mainnet", "--confirm", "--agent-public-key", "a.pub"]),
    ).toEqual({
      network: "mainnet",
      options: {
        confirm: true,
        deployer: undefined,
        agentPublicKeyFile: "a.pub",
        rpcUrl: undefined,
      },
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
      ["testnet", "--rpc", "https://rpc.example"],
      ["--network", "testnet", "testnet"],
      ["--network", "public"],
    ]) {
      expect(() => parseDeployArgs(argv), argv.join(" ")).toThrow(USAGE);
    }
  });

  it("refuses a paid deploy without the agent's public key", () => {
    for (const argv of [["--confirm"], ["--confirm", "--agent-public-key", ""]]) {
      expect(() => parseDeployArgs(["--network", "mainnet", ...argv])).toThrow(NEEDS_AGENT);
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

describe("stepBounds", () => {
  const line = { stroops: 1_000, kind: "bound", method: "" } as const;
  const bounds = stepBounds(
    [
      { ...line, step: "upload a", payer: "deployer" },
      { ...line, step: "instantiate a", payer: "deployer" },
      { ...line, step: "camp", payer: "camp" },
    ],
    300,
  );

  it("adds the inclusion fee above the 100 stroops a line counts", () => {
    expect(bounds("upload a")).toEqual({ step: "upload a", stroops: 1_200n, floor: 0n });
  });

  it("gives only an instantiation the fallback bound as a floor", () => {
    expect(bounds("instantiate a")?.floor).toBe(BigInt(FALLBACK_INSTANTIATION) + 200n);
  });

  it("has no bound for a step the deployer does not pay or the estimate does not list", () => {
    expect(bounds("camp")).toBeNull();
    expect(bounds("upload b")).toBeNull();
  });
});

describe("instantiationBound", () => {
  it("scales the testnet simulation to mainnet", () => {
    expect(instantiationBound(860_814, 2.402)).toEqual({
      stroops: 2_067_676,
      method: "testnet simulation 860814 x 2.402",
    });
  });

  it("never lets testnet's rent price push a line above the fixed bound", () => {
    expect(instantiationBound(5_000_000, 1).stroops).toBe(FALLBACK_INSTANTIATION);
    const line = instantiationBound(8_088_377, 1);
    expect(line.stroops).toBe(FALLBACK_INSTANTIATION);
    expect(line.method).toContain("fixed bound");
  });
});

describe("campLines", () => {
  // Mainnet's settings on 22 Dec 2026: the floor price and 120 days for a new entry.
  const ttl = {
    minPersistentTtl: 2_073_600,
    minTemporaryTtl: 17_280,
    persistentRentRateDenominator: 1_215n,
    tempRentRateDenominator: 2_430n,
  };

  it("prices the bytes an entry grows by, not only new entries", () => {
    const at = campLines(1_000n, ttl).map((l) => l.stroops);
    // docs/MAINNET.md shows these to four decimals.
    expect(at.map((s) => (s / 1e7).toFixed(4))).toEqual(["0.3968", "0.5737", "0.0381", "0.0921"]);
    const [deploy, grant] = OWNER_FEES;
    expect(Number(deploy)).toBeGreaterThan((at[0] ?? 0) * 1.15);
    expect(Number(grant)).toBeGreaterThan((at[1] ?? 0) * 1.15);
  });
});

describe("rentFeePerKb", () => {
  // The settings of both networks on 21 Dec 2026.
  const settings = { low: -17_000n, high: 10_000n, growth: 5_000n };

  it("is the protocol's floor at mainnet's state size", () => {
    const price = { ...settings, stateSize: 1_735_000_000n, target: 3_000_000_000n };
    expect(rentFeePerKb(price)).toBe(1_000n);
  });

  it("follows the state size below the target, as on testnet", () => {
    const price = { ...settings, stateSize: 6_823_500_000n, target: 7_000_000_000n };
    expect(rentFeePerKb(price)).toBe(9_320n);
  });

  it("rises steeply above the target", () => {
    const price = { ...settings, stateSize: 3_003_000_000n, target: 3_000_000_000n };
    expect(rentFeePerKb(price)).toBe(145_000n);
  });
});

describe("parseReturnArgs", () => {
  const to = Keypair.random().publicKey();

  it("needs a memo or an explicit --no-memo, and only sends with --confirm", () => {
    expect(parseReturnArgs(["--to", to, "--memo", "42"])).toEqual({
      to,
      memo: { type: "id", value: "42" },
      confirm: false,
    });
    expect(parseReturnArgs(["--to", to, "--no-memo", "--confirm"])).toEqual({
      to,
      memo: { type: "none" },
      confirm: true,
    });
    expect(() => parseReturnArgs(["--to", to])).toThrow(/memo/i);
  });

  it("refuses a missing or wrong address and contradictory memo flags", () => {
    expect(() => parseReturnArgs(["--memo", "42"])).toThrow(RETURN_USAGE);
    expect(() => parseReturnArgs(["--to", to.slice(0, -1), "--memo", "4"])).toThrow(/valid/);
    expect(() => parseReturnArgs(["--to", to, "--memo", "4", "--no-memo"])).toThrow(RETURN_USAGE);
  });
});
