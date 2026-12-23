/**
 * Unit tests of the exit script's file reading and destination check, and
 * of the shared command-line helpers. No network.
 */
import { describe, expect, it } from "vitest";

import type { Chain } from "../packages/core/src/chain.ts";
import { ExitUsageError } from "../packages/core/src/entry/exit.ts";
import { isTransportError, txLink, unreachable } from "./cli.ts";
import {
  bondName,
  directTransferProblem,
  dryRunSend,
  exitNav,
  exitPaysFee,
  exitSaleMinimum,
  readExitArgs,
  recoveryFileOrigin,
  wordsFromFile,
} from "./exit-input.ts";

const WORDS = Array.from({ length: 24 }, (_, i) => `w${String(i)}`);
const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };
const DEST = "GCRKEIXYH7L73ORJUO6C4SPJKCAFQOG7YMOZZGT4CQDIVHUYSG7ZGSNF";

describe("wordsFromFile", () => {
  it("reads the recovery file the app saves", () => {
    const file = JSON.stringify({ version: 1, network: "testnet", words: WORDS });
    expect(wordsFromFile(file, "bondfire-camp-testnet.json")).toEqual(WORDS);
  });

  it("reads words separated by spaces or new lines", () => {
    expect(wordsFromFile(WORDS.join("\n"), "w.txt")).toEqual(WORDS);
    expect(wordsFromFile(` ${WORDS.join(" ")} \n`, "w.txt")).toEqual(WORDS);
  });

  it("names the file when it does not hold 24 words", () => {
    expect(() => wordsFromFile("one two three", "w.txt")).toThrow(/w\.txt does not hold 24/);
    expect(() => wordsFromFile("{ broken", "r.json")).toThrow(ExitUsageError);
    expect(() => wordsFromFile(JSON.stringify({ words: "x" }), "r.json")).toThrow(
      /no list of camp words/,
    );
  });
});

describe("recoveryFileOrigin", () => {
  it("reads the network and the factory of the app's file, and nothing from plain words", () => {
    const file = { app: "bondfire", v: 1, network: "mainnet", factory: "CFACTORY", words: WORDS };
    expect(recoveryFileOrigin(JSON.stringify(file))).toEqual({
      network: "mainnet",
      factory: "CFACTORY",
    });
    const none = { network: null, factory: null };
    expect(recoveryFileOrigin(WORDS.join(" "))).toEqual(none);
    expect(recoveryFileOrigin("{ broken")).toEqual(none);
    expect(recoveryFileOrigin(JSON.stringify({ words: WORDS }))).toEqual(none);
  });
});

describe("bondName", () => {
  it("takes the first word of the deployment's label", () => {
    expect(bondName("pUSTRY (testnet stand-in)")).toBe("pUSTRY");
    expect(bondName(undefined)).toBe("USTRY");
  });
});

describe("directTransferProblem", () => {
  const usdc25 = { name: "USDC", amount: 250_000_000n, asset: USDC };
  it("refuses an address that does not exist", () => {
    expect(directTransferProblem(DEST, null, [usdc25])).toMatch(/does not exist/);
  });
  it("refuses an address without the trustline a non-zero balance needs", () => {
    expect(directTransferProblem(DEST, [], [usdc25])).toBe(
      `${DEST} has no USDC trustline. Add it first. Nothing was signed.`,
    );
  });
  it("accepts a trusting address, and balances that need no trustline", () => {
    expect(directTransferProblem(DEST, [USDC], [usdc25])).toBeNull();
    expect(
      directTransferProblem(DEST, [], [{ name: "pUSTRY", amount: 5n, asset: null }]),
    ).toBeNull();
    expect(directTransferProblem(DEST, null, [{ ...usdc25, amount: 0n }])).toBeNull();
  });
});

describe("readExitArgs", () => {
  const send = ["--to", DEST, "--memo", "123456"];
  const refusal = (...argv: string[]) => {
    try {
      readExitArgs(argv);
    } catch (error) {
      if (error instanceof ExitUsageError) return error.message;
      throw error;
    }
    throw new Error("expected an ExitUsageError");
  };

  it("takes --sell-at-least as USDC and leaves the other options alone", () => {
    for (const own of [["--sell-at-least", "24.5"], ["--sell-at-least=24.5"]]) {
      const o = readExitArgs(["--entry-only", ...own, ...send]);
      expect(o).toMatchObject({ sellAtLeast: 245_000_000n, to: DEST, entryOnly: true });
    }
  });

  it("has no minimum of the owner's unless one is given", () => {
    expect(readExitArgs(send).sellAtLeast).toBeNull();
  });

  it("refuses it without --to, twice, or without an amount above zero", () => {
    expect(refusal("--sell-at-least", "24.5")).toMatch(/needs --to/);
    expect(refusal(...send, "--sell-at-least", "1", "--sell-at-least=2")).toMatch(/twice/);
    for (const bad of ["0", "-1", "1,5", "abc", "1.23456789"]) {
      expect(refusal(...send, "--sell-at-least", bad)).toMatch(/amount of USDC above zero/);
    }
    expect(refusal(...send, "--sell-at-least")).toMatch(/amount of USDC above zero/);
  });
});

describe("exitPaysFee", () => {
  const xlm = (n: number) => BigInt(n) * 10_000_000n;
  const maxFee = (...argv: string[]) => readExitArgs(["--to", DEST, "--no-memo", ...argv]).maxFee;

  it("pays a high mainnet fee only up to --max-fee", () => {
    expect(maxFee()).toBeNull();
    expect(exitPaysFee("mainnet", xlm(2), maxFee())).toBe(true);
    expect(exitPaysFee("mainnet", xlm(2) + 1n, maxFee())).toBe(false);
    expect(exitPaysFee("mainnet", xlm(66), maxFee("--max-fee", "66"))).toBe(true);
    expect(exitPaysFee("mainnet", xlm(67), maxFee("--max-fee=66"))).toBe(false);
    expect(() => maxFee("--max-fee", "0")).toThrow(/amount of XLM above zero/);
  });

  it("does not stop on testnet unless it is told to", () => {
    expect(exitPaysFee("testnet", xlm(50), null)).toBe(true);
    expect(exitPaysFee("testnet", xlm(50), xlm(10))).toBe(false);
  });
});

describe("exitNav", () => {
  const answering = (timestamp: number) => {
    const asked: string[] = [];
    const chain = {
      read: (_contract: string, method: string) => {
        asked.push(method);
        return Promise.resolve(
          method === "decimals" ? 8 : { price: 108_446_000n, timestamp: BigInt(timestamp) },
        );
      },
    };
    return { asked, chain: chain as unknown as Chain };
  };

  it("reads the feed through the chain it is given, the one --rpc names", async () => {
    const { asked, chain } = answering(Math.floor(Date.now() / 1000) - 60);
    expect(await exitNav(chain)).toBe(10_844_600n);
    expect(asked).toEqual(["decimals", "lastprice"]);
  });

  it("is null when the reading is old or the server does not answer", async () => {
    expect(await exitNav(answering(1_797_300_530 - 864_000).chain)).toBeNull();
    const down = { read: () => Promise.reject(new TypeError("fetch failed")) };
    expect(await exitNav(down as unknown as Chain)).toBeNull();
  });
});

describe("exitSaleMinimum", () => {
  // 23 USTRY as quoted on 23 Dec 2026: 0.07% above the usual minimum.
  const bonds = 230_000_000n;
  const quote = 248_353_000n;
  const nav = 10_844_600n;

  it("keeps the usual minimum when the owner names none", () => {
    expect(exitSaleMinimum("mainnet", bonds, quote, nav, null)).toEqual({ atLeast: 248_178_671n });
    expect(exitSaleMinimum("mainnet", bonds, quote, null, null)).toEqual({
      atLeast: null,
      why: "NAV unavailable",
    });
  });

  it("sells at the owner's minimum without a NAV, or under the usual minimum", () => {
    expect(exitSaleMinimum("mainnet", bonds, null, null, 240_000_000n)).toEqual({
      atLeast: 240_000_000n,
    });
    expect(exitSaleMinimum("mainnet", bonds, 241_000_000n, nav, 240_500_000n)).toEqual({
      atLeast: 240_500_000n,
    });
  });

  it("never sells under the pool's quote less 0.5%, whatever the owner accepts", () => {
    expect(exitSaleMinimum("mainnet", bonds, quote, null, 10_000_000n)).toEqual({
      atLeast: 247_111_235n,
    });
  });
});

describe("dryRunSend", () => {
  it("counts the camp's USDC and XLM and the sale minimum, not only what the entry wallet holds now", () => {
    // A full camp: the entry wallet holds no USDC yet, the camp 55.66 USDC, the bonds sell for at least 9.73.
    const plan = dryRunSend(
      { usdc: 0n, xlm: 98_642_530_663n },
      { usdc: 556_630_228n, xlm: 0n },
      97_317_060n,
    );
    expect(plan.usdc).toBe(653_947_288n);
    expect(plan.xlm).toBe(98_642_530_663n);
    expect(plan.note).toBe(
      "(now 0.0000000 USDC and 9864.2530663 XLM, + 55.6630228 USDC and 0.0000000 XLM from the camp, + 9.7317060 USDC from the sale, its minimum at today's quote; less the fees of the steps above)",
    );
  });

  it("names only what the entry wallet holds when the camp is empty and nothing is sold", () => {
    const plan = dryRunSend({ usdc: 10_000_000n, xlm: 5n }, { usdc: 0n, xlm: 0n }, null);
    expect(plan).toEqual({
      usdc: 10_000_000n,
      xlm: 5n,
      note: "(now 1.0000000 USDC and 0.0000005 XLM; less the fees of the steps above)",
    });
  });
});

describe("cli helpers", () => {
  it("links a transaction on each network", () => {
    expect(txLink("testnet", "ab")).toBe("https://stellar.expert/explorer/testnet/tx/ab");
    expect(txLink("mainnet", "ab")).toBe("https://stellar.expert/explorer/public/tx/ab");
  });

  it("tells a transport failure from an answer", () => {
    const fetchFailed = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
    });
    expect(isTransportError(fetchFailed)).toBe(true);
    expect(isTransportError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isTransportError(new Error("simulation failed: HostError"))).toBe(false);
    expect(isTransportError(Object.assign(new Error("x"), { code: "ERR_BAD_REQUEST" }))).toBe(
      false,
    );
  });

  it("names the host it could not reach", () => {
    expect(unreachable("https://soroban-testnet.stellar.org")).toBe(
      "could not reach soroban-testnet.stellar.org: nothing was checked. Check your network or proxy and run it again.",
    );
  });
});
