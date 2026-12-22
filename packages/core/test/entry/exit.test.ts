import { readFileSync } from "node:fs";
import {
  Account,
  AccountRequiresMemoError,
  Asset,
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  type Memo,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { NETWORKS } from "../../src/chain.ts";
import {
  ExitUsageError,
  MemoError,
  MemoryEntryStore,
  UNIT,
  checkDirectTransfer,
  checkMemoRequired,
  isMuxedAddress,
  memoRequiredFromData,
  exitNetwork,
  parseExitArgs,
  splitSecretInput,
  type ExchangeMemo,
} from "../../src/entry/index.ts";
import { exchangeSendOperations, toSdkMemo } from "../../src/entry/wallet.ts";

/** The labelled practice exchange of config/testnet.json (SEP-29 `config.memo_required`). */
const PRACTICE_EXCHANGE = (
  JSON.parse(readFileSync(new URL("../../../../config/testnet.json", import.meta.url), "utf8")) as {
    exchange: { address: string; label: string };
  }
).exchange;
/** The practice exchange with ID 424242 as a muxed M address. */
const MUXED = "MCRKEIXYH7L73ORJUO6C4SPJKCAFQOG7YMOZZGT4CQDIVHUYSG7ZGAAAAAAAABTZGLAOY";

const NAV_7 = 10_834_580n;

const usage = (argv: string[]): ExitUsageError => {
  try {
    parseExitArgs(argv);
  } catch (error) {
    if (error instanceof ExitUsageError) return error;
    throw error;
  }
  throw new Error("expected an ExitUsageError");
};

/** A classic send to the practice exchange, built with the SDK exactly as the exit script does. */
function exchangeSend(memo: ExchangeMemo) {
  const builder = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  });
  const ops = exchangeSendOperations(
    Keypair.random().publicKey(),
    PRACTICE_EXCHANGE.address,
    { usdc: 0n, xlm: 5n * UNIT },
    new Asset("USDC", Keypair.random().publicKey()),
    null,
  );
  for (const op of ops) builder.addOperation(op);
  const sdkMemo: Memo | undefined = toSdkMemo(memo);
  if (sdkMemo) builder.addMemo(sdkMemo);
  return builder.setTimeout(60).build();
}

describe("the network of an exit", () => {
  const none = { network: null, record: null };

  it("is the recovery file's own, and testnet only when nothing names one", () => {
    expect(exitNetwork(none, "mainnet")).toBe("mainnet");
    expect(exitNetwork(none, "testnet")).toBe("testnet");
    expect(exitNetwork(none, null)).toBe("testnet");
    expect(exitNetwork({ ...none, network: "mainnet" }, null)).toBe("mainnet");
    expect(exitNetwork({ ...none, network: "mainnet" }, "mainnet")).toBe("mainnet");
  });

  it("refuses a file of another network than --network, and a rehearsal record on mainnet", () => {
    expect(() => exitNetwork({ ...none, network: "testnet" }, "mainnet")).toThrow(
      "The recovery file is for mainnet, not testnet. Leave --network out.",
    );
    expect(() => exitNetwork(none, "futurenet")).toThrow(ExitUsageError);
    expect(() => exitNetwork({ ...none, record: "r.json" }, "mainnet")).toThrow(/testnet only/);
  });
});

describe("npm run exit options (SPEC 4.5, I19)", () => {
  it("exit_script_exchange_send_requires_memo", () => {
    expect(PRACTICE_EXCHANGE.label).toMatch(/memo required/);
    // No memo and no --no-memo: refused before the words are read.
    expect(() => parseExitArgs(["--to", PRACTICE_EXCHANGE.address])).toThrow(
      "Memo missing. Nothing was sent.",
    );
    expect(() => parseExitArgs(["--to", PRACTICE_EXCHANGE.address, "--entry-only"])).toThrow(
      MemoError,
    );
    // --no-memo on purpose passes the parser, but the practice exchange sets
    // SEP-29 `config.memo_required` (Horizon's data_attr), so the send is refused.
    const noMemo = parseExitArgs(["--to", PRACTICE_EXCHANGE.address, "--no-memo"]);
    expect(noMemo.memo).toEqual({ type: "none" });
    const required = memoRequiredFromData({ "config.memo_required": "MQ==" });
    expect(required).toBe(true);
    expect(() => {
      checkMemoRequired(noMemo.memo ?? { type: "none" }, false, required);
    }).toThrow("This exchange needs a memo (SEP-29). Nothing was sent.");
    // With --memo: an ID memo on the classic transaction itself.
    const withMemo = parseExitArgs(["--to", PRACTICE_EXCHANGE.address, "--memo", "424242"]);
    expect(withMemo.memo).toEqual({ type: "id", value: "424242" });
    const tx = exchangeSend(withMemo.memo ?? { type: "none" });
    expect(tx.memo.type).toBe("id");
    expect(tx.memo.value).toBe("424242");
    expect(tx.operations[0]).toMatchObject({
      type: "payment",
      destination: PRACTICE_EXCHANGE.address,
    });
    expect(exchangeSend({ type: "none" }).memo.type).toBe("none");
  });

  it("reads defaults and every flag", () => {
    expect(parseExitArgs([])).toEqual({
      network: null,
      wordsFile: null,
      to: null,
      memo: null,
      asUsdc: false,
      entryOnly: false,
      feeSource: null,
      feeSourceKeyFile: null,
      direct: null,
      rpcUrl: null,
      horizonUrl: null,
      dryRun: false,
      writeEntryKey: null,
      record: null,
    });
    const fee = Keypair.random().publicKey();
    expect(
      parseExitArgs([
        "--network=mainnet",
        "--words-file",
        "./w.txt",
        "--to",
        PRACTICE_EXCHANGE.address,
        "--memo=memo text",
        "--as-usdc",
        "--fee-source",
        fee,
        "--fee-source-key-file",
        "./k.txt",
        "--rpc",
        "https://rpc.example",
        "--horizon",
        "https://horizon.example",
        "--dry-run",
      ]),
    ).toEqual({
      network: "mainnet",
      wordsFile: "./w.txt",
      to: PRACTICE_EXCHANGE.address,
      memo: { type: "text", value: "memo text" },
      asUsdc: true,
      entryOnly: false,
      feeSource: fee,
      feeSourceKeyFile: "./k.txt",
      direct: null,
      rpcUrl: "https://rpc.example",
      horizonUrl: "https://horizon.example",
      dryRun: true,
      writeEntryKey: null,
      record: null,
    });
    // An M address carries its own ID and needs no memo.
    expect(parseExitArgs(["--to", MUXED]).memo).toEqual({ type: "none" });
    expect(isMuxedAddress(MUXED)).toBe(true);
    expect(isMuxedAddress(PRACTICE_EXCHANGE.address)).toBe(false);
  });

  it("never reads the camp words from the command line", () => {
    expect(usage(["abandon", "ability", "able"]).message).toMatch(
      /never read from the command line/,
    );
    expect(usage(["--to", PRACTICE_EXCHANGE.address, "--memo", "1", "abandon"]).message).toMatch(
      /never read from the command line/,
    );
  });

  it("refuses contradictory or incomplete options", () => {
    const g = Keypair.random().publicKey();
    expect(usage(["--bogus"]).message).toBe("Unknown option --bogus.");
    expect(usage(["--to"]).message).toBe("--to needs a value.");
    expect(usage(["--to", "--memo"]).message).toBe("--to needs a value.");
    expect(usage(["--rpc", "a", "--rpc", "b"]).message).toBe("--rpc is given twice.");
    expect(usage(["--network", "futurenet"]).message).toMatch(/testnet or mainnet/);
    expect(usage(["--to", g, "--memo", "1", "--no-memo"]).message).toMatch(/together/);
    expect(usage(["--memo", "1"]).message).toMatch(/need --to/);
    expect(usage(["--as-usdc"]).message).toMatch(/need --to/);
    expect(usage(["--entry-only"]).message).toMatch(/needs --to/);
    expect(usage(["--to", "GABC", "--memo", "1"]).message).toMatch(/G… or M…/);
    expect(usage(["--fee-source", "SABC"]).message).toMatch(/G address/);
    expect(usage(["--fee-source-key-file", "k"]).message).toMatch(/needs --fee-source/);
    expect(usage(["--to", g, "--memo", "1", "--entry-only", "--fee-source", g]).message).toMatch(
      /--entry-only makes none/,
    );
  });

  it("--record is for a testnet rehearsal only", () => {
    expect(parseExitArgs(["--record", "r.json"])).toMatchObject({ record: "r.json" });
    expect(parseExitArgs([]).record).toBeNull();
    expect(usage(["--network", "mainnet", "--record", "r.json"]).message).toMatch(/testnet only/);
  });

  it("--write-entry-key stands alone", () => {
    expect(parseExitArgs(["--write-entry-key", "./entry.key", "--words-file", "w"])).toMatchObject({
      writeEntryKey: "./entry.key",
      wordsFile: "w",
    });
    expect(usage(["--write-entry-key", "k", "--dry-run"]).message).toMatch(/alone/);
    expect(usage(["--write-entry-key", "k", "--rpc", "r"]).message).toMatch(/alone/);
  });

  it("refuses --direct-soroban-transfer to M addresses and memo-required accounts", () => {
    const g = Keypair.random().publicKey();
    expect(parseExitArgs(["--direct-soroban-transfer", g]).direct).toBe(g);
    expect(usage(["--direct-soroban-transfer", MUXED]).message).toMatch(/carries no memo/);
    expect(usage(["--direct-soroban-transfer", "CABC"]).message).toMatch(/G address/);
    expect(usage(["--direct-soroban-transfer", g, "--to", g, "--memo", "1"]).message).toMatch(
      /cannot be combined/,
    );
    expect(() => {
      checkDirectTransfer(memoRequiredFromData({ "config.memo_required": "MQ==" }));
    }).toThrow(/requires a memo \(SEP-29\)/);
    expect(() => {
      checkDirectTransfer(memoRequiredFromData(undefined));
    }).not.toThrow();
    expect(memoRequiredFromData({ "config.memo_required": "MA==" })).toBe(false);
  });

  it("splits the secret input: 24 words, then the fee source's key", () => {
    const words = Array.from({ length: 24 }, (_, i) => `w${String(i)}`);
    expect(splitSecretInput(words.join(" "), true, false)).toEqual({ words, feeKey: null });
    expect(splitSecretInput(`${words.join("\n")}\nSKEY\n`, true, true)).toEqual({
      words,
      feeKey: "SKEY",
    });
    expect(splitSecretInput(" SKEY ", false, true)).toEqual({ words: null, feeKey: "SKEY" });
    expect(() => splitSecretInput(words.slice(1).join(" "), true, false)).toThrow(
      /24 camp words on standard input/,
    );
    expect(() => splitSecretInput("", false, true)).toThrow(/secret key/);
  });

  it("keeps one process's leaf counter, starting from a restore", async () => {
    const store = new MemoryEntryStore();
    const first = await store.reserveLeaf((local) => {
      expect(local).toBeNull();
      return { leaf: 7, reuse: false };
    });
    expect(first.leaf).toBe(7);
    await store.reserveLeaf((local) => {
      expect(local).toBe(7);
      return { leaf: 8, reuse: false };
    });
    await expect(
      store.reserveLeaf(() => {
        throw new Error("refused");
      }),
    ).rejects.toThrow("refused");
    await store.reserveLeaf((local) => {
      expect(local).toBe(8);
      return { leaf: 9, reuse: false };
    });
    await store.savePending({ entry: null, expiredUnlanded: 2 });
    expect((await store.loadPending()).expiredUnlanded).toBe(2);
    await store.saveLastNav(NAV_7);
    expect(await store.loadLastNav()).toBe(NAV_7);
  });
});

// Live check against the real testnet account. CI runs it in testnet.yml
// (BONDFIRE_LIVE_TESTNET=1); `npm test` skips it, so no unit test touches the network.
describe.runIf(process.env["BONDFIRE_LIVE_TESTNET"] === "1")(
  "practice exchange on testnet (live, read-only)",
  () => {
    it("exit_script_exchange_send_requires_memo (live SEP-29 check, nothing is submitted)", async () => {
      const horizon = new Horizon.Server(NETWORKS.testnet.horizonUrl);
      const account = await horizon.loadAccount(PRACTICE_EXCHANGE.address);
      expect(memoRequiredFromData(account.data_attr)).toBe(true);
      // The JS SDK's SEP-29 check, the one Horizon submission runs, refuses a memo-less send…
      await expect(
        horizon.checkMemoRequired(exchangeSend({ type: "none" })),
      ).rejects.toBeInstanceOf(AccountRequiresMemoError);
      // …and lets the same send with its memo through.
      await expect(
        horizon.checkMemoRequired(exchangeSend({ type: "id", value: "424242" })),
      ).resolves.toBeUndefined();
    }, 30_000);
  },
);
