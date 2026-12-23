/**
 * The whole Bondfire flow on testnet, with throwaway keys and no secret:
 *
 *   npx tsx scripts/demo.ts
 *   npx tsx scripts/demo.ts --words-file <new file>
 *
 * With `--words-file` the throwaway camp words are written to a new file
 * (mode 0600), so `npm run exit -- --words-file <file>` can take out what
 * the run leaves in the camp.
 *
 * 1. A new camp seed (24 words) and its keys: ML-DSA-65, LMS, entry wallet.
 * 2. Friendbot plays the exchange: it funds the entry wallet with XLM.
 * 3. The entry wallet adds the USDC trustline and converts XLM to real
 *    testnet USDC on the DEX.
 * 4. The camp is deployed through the factory with both proofs of
 *    possession, and the USDC is swept into it.
 * 5. The owner grants a keeper's pass (rule 0: ML-DSA-65 + LMS): $10 every
 *    week, and one more $10 on a dip.
 * 6. The keeper buys pUSTRY through the pool, signed by its ML-DSA key and
 *    bounded by the spending limit and the swap guard.
 * 7. Rogue keeper: five out-of-bounds requests, each rejected by the
 *    contracts in simulation with its error code.
 * 8. Take out: the owner moves the pUSTRY to the entry wallet, which sells
 *    it on the pool and sends XLM on with a memo.
 *
 * Every transaction hash is printed with an explorer link. The testnet is
 * shared: when another transaction changes the state a transaction was
 * simulated against, the step is tried again and the output says so.
 *
 * Exits 1 when a step fails, 2 on a wrong command line, and 75 when testnet
 * storage is so expensive right now that a step's fee is over the most a
 * transaction can offer (scripts/testnet-rent.ts): the flow did not finish,
 * and not because of this code.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import {
  SimulationError,
  calls,
  deployCamp,
  nextLeaf,
  ownerSigner,
  submitCampCall,
  type CampConfig,
} from "../packages/core/src/camp.ts";
import { Chain, NETWORKS, retryRpc } from "../packages/core/src/chain.ts";
import { toHex } from "../packages/core/src/hex.ts";
import {
  campSalt,
  entryKeypair,
  mlDsaKeyHash,
  newSeed,
  ownerLms,
  ownerMlDsa,
  seedToWords,
} from "../packages/core/src/keys.ts";
import { PERIOD_WEEK } from "../packages/core/src/entry/plan.ts";
import { addr, i128, u128, u32 } from "../packages/core/src/scval.ts";
import {
  StellarRefusal,
  TransactionFailedError,
  UNIT,
  destMinFromQuote,
  isPriceRefusal,
  saleFloor,
  toDecimal,
  toUnits,
  type ResultCodes,
} from "../packages/core/src/entry/index.ts";
import { pathAssets } from "../packages/core/src/entry/wallet.ts";
import { LocalAccountFeePayer } from "../packages/keeper/src/fee-payer/index.ts";
import { submitBuy } from "../packages/keeper/src/keeper.ts";
import { rogueKeeper, rogueTarget } from "../packages/practice/src/rogue.ts";
import { isTransportError, unreachable } from "./cli.ts";
import { rentPrice } from "./mainnet-estimate.ts";
import { EXIT_RENT, feeOverMaximum, rentIsHigh, rentLines } from "./testnet-rent.ts";

const config = JSON.parse(
  readFileSync(new URL("../config/testnet.json", import.meta.url), "utf8"),
) as {
  contracts: {
    factory: string;
    mldsaVerifier: string;
    lmsVerifier: string;
    swapGuard: string;
    spendingLimit: string;
  };
  assets: { usdc: string; usdcIssuer: string; ustry: string };
  pool: { address: string; usdcIdx: number; ustryIdx: number };
};
const camp: CampConfig = {
  factory: config.contracts.factory,
  mldsaVerifier: config.contracts.mldsaVerifier,
  lmsVerifier: config.contracts.lmsVerifier,
  pool: config.pool.address,
  usdc: config.assets.usdc,
  ustry: config.assets.ustry,
  usdcIdx: config.pool.usdcIdx,
  ustryIdx: config.pool.ustryIdx,
};

/** Tries of the first trade and of the take-out sale; each failed try is quoted again. */
const TRADE_TRIES = 3;
const STEPS = [
  "keys",
  "friendbot funds the entry wallet",
  "convert XLM to USDC",
  "deploy the camp and sweep",
  "grant the keeper's pass",
  "keeper buy",
  "rogue keeper",
  "take out, sell and send",
] as const;

const chain = new Chain(NETWORKS.testnet);
const EXPLORER = "https://stellar.expert/explorer/testnet";
const link = (hash: string) => `${EXPLORER}/tx/${hash}`;
const say = (what: string, detail = "") =>
  process.stdout.write(`${what}${detail ? `  ${detail}` : ""}\n`);
/** Two decimals of a 7-decimal amount, rounded down, in integers. */
const usd = (n: bigint) => toDecimal(n).slice(0, -5);

/** What the run has done so far: for the closing block and for a stop. */
const run = {
  started: Date.now(),
  step: 0,
  landed: [] as string[],
  failed: [] as string[],
  refused: 0,
  camp: "",
  bought: false,
};
/** Prints a landed transaction and counts it. */
function landed(what: string, hash: string, detail = ""): void {
  run.landed.push(hash);
  say(what, `${detail ? `${detail}  ` : ""}${link(hash)}`);
}
/** Prints a transaction that failed and is tried again, and counts it. */
function triedAgain(hash: string, why: string): void {
  run.failed.push(hash);
  say("  tried again", `${why}; the failed try spent only its fee  ${link(hash)}`);
}

async function classic(source: Keypair, ops: ReturnType<typeof Operation.payment>[], memo?: Memo) {
  const loaded = await retryRpc("loadAccount", () => chain.horizon.loadAccount(source.publicKey()));
  const account = new Account(loaded.accountId(), loaded.sequenceNumber());
  // The classic fee and time bounds from the network's clock, as the app uses.
  const builder = await chain.builder(account, "classic");
  for (const op of ops) builder.addOperation(op);
  if (memo) builder.addMemo(memo);
  const tx = builder.build();
  tx.sign(source);
  // Horizon's submitTransaction runs the SEP-29 memo-required check.
  // The same signed transaction lands once at most, so a busy Horizon is asked again.
  return (await retryRpc("submitTransaction", () => chain.horizon.submitTransaction(tx))).hash;
}

/**
 * Trades 30 XLM for USDC on the testnet DEX, for at least the quote less 1%.
 * The price there moves with every visitor's trade; when it left the minimum
 * behind, the trade did nothing and is quoted again.
 */
async function convert(entry: Keypair, usdc: Asset): Promise<{ hash: string; atLeast: bigint }> {
  for (let attempt = 1; ; attempt++) {
    const paths = await chain.horizon.strictSendPaths(Asset.native(), "30", [usdc]).call();
    const quote = paths.records[0];
    if (quote === undefined) throw new Error("no XLM -> USDC path on the testnet DEX");
    // In integers (no float on a money path).
    const atLeast = destMinFromQuote(toUnits(quote.destination_amount));
    try {
      const hash = await classic(entry, [
        Operation.changeTrust({ asset: usdc }),
        Operation.pathPaymentStrictSend({
          sendAsset: Asset.native(),
          sendAmount: "30",
          destination: entry.publicKey(),
          destAsset: usdc,
          destMin: toDecimal(atLeast),
          // The quote is for its own route, so the payment takes that route.
          path: pathAssets(quote.path),
        }),
      ]);
      return { hash, atLeast };
    } catch (error) {
      const refused = horizonRefusal(error);
      if (attempt >= TRADE_TRIES || refused === null || !isPriceRefusal(refused.reason))
        throw error;
      triedAgain(refused.hash, "the price moved between the quote and the trade; quoted again");
      await chain.nextLedger();
    }
  }
}

/**
 * `holder`'s balance as of ledger `since` or later: the public server is
 * several machines, and one of them can be a ledger behind the transaction
 * that just changed it.
 */
async function balance(token: string, holder: string, since: number): Promise<bigint> {
  return (await chain.read(token, "balance", [addr(holder)], undefined, since)) as bigint;
}

/** What Horizon says about a transaction it refused. */
interface HorizonExtras {
  result_codes?: ResultCodes;
  envelope_xdr?: string;
}

const DEMO_USAGE = "usage: npm run demo [-- --words-file <new file>]";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${DEMO_USAGE}\n`);
    return;
  }
  let wordsFile: string | undefined;
  try {
    wordsFile = parseArgs({
      args: argv,
      options: { "words-file": { type: "string" } },
    }).values["words-file"];
  } catch {
    process.stderr.write(`${DEMO_USAGE}\n`);
    process.exit(2);
  }
  // The testnet is reset from time to time; the deployment must exist.
  try {
    await chain.rpc.getContractWasmByContractId(camp.factory);
  } catch (err) {
    if (isTransportError(err)) {
      throw new Error(unreachable(chain.network.rpcUrl, "nothing was sent"), { cause: err });
    }
    throw new Error(
      `the factory in config/testnet.json could not be read (${causeOf(err)}); if the testnet was reset, run npm run deploy:testnet`,
      { cause: err },
    );
  }

  run.step = 1;
  const seed = newSeed();
  const words = seedToWords(seed);
  if (wordsFile === undefined) {
    say(
      "camp words",
      `24 made for this run, first three: ${words.slice(0, 3).join(" ")} … (throwaway, not saved)`,
    );
  } else {
    writeFileSync(wordsFile, `${words.join(" ")}\n`, { mode: 0o600, flag: "wx" });
    say("camp words", `24 made for this run, written to ${wordsFile} (throwaway)`);
  }
  const keys = { mldsa: ownerMlDsa(seed, "testnet"), lms: ownerLms(seed, "testnet") };
  const entry = entryKeypair(seed, "testnet");
  say("entry wallet", entry.publicKey());

  run.step = 2;
  await chain.friendbot(entry.publicKey());
  say("friendbot plays the exchange", "10,000 testnet XLM to the entry wallet");

  run.step = 3;
  const usdcAsset = new Asset("USDC", config.assets.usdcIssuer);
  const converted = await convert(entry, usdcAsset);
  landed(
    "converted XLM to USDC",
    converted.hash,
    `30 XLM -> at least ${usd(converted.atLeast)} USDC`,
  );

  run.step = 4;
  const salt = campSalt(seed, "testnet");
  const { camp: vault, result: deployed } = await deployCamp(
    chain,
    entry,
    camp.factory,
    keys,
    salt,
    (miss) => {
      triedAgain(miss.hash, "another camp was deployed in between (the factory's shared counter)");
    },
  );
  run.camp = vault;
  landed("camp deployed", deployed.hash, vault);
  const usdcHeld = await balance(camp.usdc, entry.publicKey(), deployed.ledger);
  const sweep = await chain.invoke(entry, camp.usdc, "transfer", [
    addr(entry.publicKey()),
    addr(vault),
    i128(usdcHeld),
  ]);
  landed("swept into the camp", sweep.hash, `${usd(usdcHeld)} USDC`);

  run.step = 5;
  const agent = ml_dsa65.keygen(crypto.getRandomValues(new Uint8Array(32)));
  const reserves = (await chain.read(camp.pool, "get_reserves")) as bigint[];
  const spot = ((reserves[camp.usdcIdx] ?? 0n) * UNIT) / (reserves[camp.ustryIdx] ?? 1n);
  const maxPrice = (spot * 103n) / 100n;
  const plan = { amount: 10n * UNIT, buys: 2, period: PERIOD_WEEK };
  const latest = (await chain.rpc.getLatestLedger()).sequence;
  const validUntil = latest + PERIOD_WEEK;
  const grantLeaf = await nextLeaf(chain, vault);
  const grant = await submitCampCall(
    chain,
    entry,
    calls.grantKeeper(vault, mlDsaKeyHash(agent.publicKey), plan, maxPrice, validUntil),
    vault,
    ownerSigner(chain, camp, keys, grantLeaf),
  );
  landed(
    "keeper's pass granted",
    grant.hash,
    `up to ${usd(plan.amount)} USDC a week and one more ${usd(plan.amount)} on a dip, ceiling ${usd(maxPrice)}, LMS leaf ${grantLeaf}`,
  );
  const keeper = (await chain.read(vault, "keeper", [], undefined, grant.ledger)) as {
    buy_rule: number;
    pay_rule: number;
    max_price: bigint;
  };

  // The same buy as the hosted keeper: a fresh quote, out_min at most 0.5%
  // under it, and one more try only after a failure that proves nothing landed.
  run.step = 6;
  const feePayer = Keypair.random();
  await chain.friendbot(feePayer.publicKey());
  const { amount } = plan;
  const buyer = { chain, feePayer: new LocalAccountFeePayer(feePayer), config: camp, agent };
  const buy = await submitBuy(buyer, vault, keeper, amount, (error) => {
    // The same buy at the same rent price would be refused again.
    if (feeOverMaximum(error) !== null) throw error;
    if (error instanceof TransactionFailedError) triedAgain(error.hash, "quoted again");
    else say("  tried again", `quoted again after: ${causeOf(error)}`);
  });
  run.bought = true;
  const ustryBought = await balance(camp.ustry, vault, buy.ledger);
  landed(
    "keeper buy",
    buy.hash,
    `${usd(amount)} USDC -> ${usd(ustryBought)} pUSTRY (signed by the keeper's ML-DSA-65 key alone)`,
  );

  // Each request is outside the pass and must be refused by the contracts,
  // with the error code the rule implies.
  run.step = 7;
  const target = await rogueTarget(
    chain,
    {
      ...camp,
      spendingLimit: config.contracts.spendingLimit,
      swapGuard: config.contracts.swapGuard,
    },
    vault,
    buy.ledger,
  );
  const rogue = await rogueKeeper(chain, camp, agent, feePayer.publicKey(), target);
  for (const r of rogue) {
    if (r.outcome !== "refused") {
      throw new Error(
        `rogue keeper: "${r.name}" was ${r.outcome === "refused_other" ? `refused by another check (${codeName(r.code)})` : r.outcome.replace("_", " ")}, not by the pass (expected code ${r.expected.join(" or ")})`,
      );
    }
    run.refused++;
    say(
      "rogue keeper rejected",
      `${r.name}: Error(Contract, #${String(r.code)}) by the ${r.control ?? "?"}`,
    );
  }

  run.step = 8;
  const takeLeaf = await nextLeaf(chain, vault);
  const takeOut = await submitCampCall(
    chain,
    entry,
    calls.transfer(camp.ustry, vault, entry.publicKey(), ustryBought),
    vault,
    ownerSigner(chain, camp, keys, takeLeaf),
  );
  landed(
    "taken out to the entry wallet",
    takeOut.hash,
    `${usd(ustryBought)} pUSTRY, LMS leaf ${takeLeaf}`,
  );
  await balance(camp.ustry, entry.publicKey(), takeOut.ledger);
  const { hash: saleHash, quoted } = await sell(entry, ustryBought);
  landed(
    "sold in the entry wallet",
    saleHash,
    `${usd(ustryBought)} pUSTRY -> about ${usd(quoted)} USDC`,
  );
  const exchange = Keypair.random();
  await chain.friendbot(exchange.publicKey());
  const send = await classic(
    entry,
    [
      Operation.payment({
        destination: exchange.publicKey(),
        asset: Asset.native(),
        amount: "100",
      }),
    ],
    Memo.id("424242"),
  );
  landed("sent to an exchange-like account", send, "100 XLM with memo 424242");

  const mark = await nextLeaf(chain, vault);
  const seconds = Math.round((Date.now() - run.started) / 1000);
  const retried =
    run.failed.length === 0 ? "" : `, plus ${run.failed.length} failed and tried again`;
  process.stdout.write(
    [
      "",
      `done in ${seconds} s: ${run.landed.length} testnet transactions${retried}; ${run.refused} rogue-keeper requests refused`,
      "  owner keys (ML-DSA-65 + LMS): proved possession at the deploy, then granted the pass and took the bonds out under rule 0",
      `  keeper key (ML-DSA-65 alone): bought ${usd(amount)} USDC of pUSTRY inside the pass; its ${run.refused} requests outside the pass were refused (codes above)`,
      `  camp ${vault}  ${EXPLORER}/contract/${vault}`,
      `  LMS leaves used: 0 (proof of possession), ${grantLeaf} (pass), ${takeLeaf} (take-out); next leaf ${mark}`,
      "",
    ].join("\n"),
  );
}

/**
 * Sells `bonds` pUSTRY on the pool with `saleFloor` under a fresh quote.
 * When the price moved between the quote and the ledger (another trade on
 * the shared pool), the sale fails having moved nothing; it is quoted and
 * sent again, up to {@link SALE_TRIES} times.
 */
async function sell(entry: Keypair, bonds: bigint): Promise<{ hash: string; quoted: bigint }> {
  for (let attempt = 1; ; attempt++) {
    const quoted = (await chain.read(camp.pool, "estimate_swap", [
      u32(camp.ustryIdx),
      u32(camp.usdcIdx),
      u128(bonds),
    ])) as bigint;
    try {
      const sale = await chain.invoke(entry, camp.pool, "swap", [
        addr(entry.publicKey()),
        u32(camp.ustryIdx),
        u32(camp.usdcIdx),
        u128(bonds),
        u128(saleFloor(quoted)),
      ]);
      return { hash: sale.hash, quoted };
    } catch (error) {
      if (attempt >= TRADE_TRIES) throw error;
      if (error instanceof Error && error.message.startsWith("simulation failed")) {
        // Nothing was sent. A server that is a ledger behind does not see the bonds yet.
        await chain.nextLedger();
        continue;
      }
      if (!(error instanceof TransactionFailedError)) throw error;
      triedAgain(
        error.hash,
        "the sale failed, most likely because the pool price moved between the quote and the sale; quoted again",
      );
    }
  }
}

/** A contract error code with what it means, where a reader may not know it. */
function codeName(code: number | null): string {
  if (code === null) return "no code";
  if (code === 2006) return "code 2006: the pool's price moved since the quote";
  return `code ${String(code)}`;
}

/** A classic transaction that Horizon refused, with its hash; null for any other error. */
function horizonRefusal(err: unknown): { hash: string; reason: StellarRefusal } | null {
  const extras = (err as { response?: { data?: { extras?: HorizonExtras } } }).response?.data
    ?.extras;
  if (extras?.result_codes === undefined || extras.envelope_xdr === undefined) return null;
  const tx = TransactionBuilder.fromXdr(extras.envelope_xdr, chain.network.passphrase);
  return { hash: toHex(tx.hash()), reason: new StellarRefusal(extras.result_codes) };
}

/** The reason a step stopped, in words. */
function causeOf(err: unknown): string {
  if (err instanceof TransactionFailedError) {
    return `transaction ${err.hash} reached the ledger and failed; only its fee was spent (${link(err.hash)})`;
  }
  if (err instanceof SimulationError)
    return `the contracts refused it in simulation: ${err.message}`;
  const refused = horizonRefusal(err);
  if (refused !== null)
    return `Horizon refused the transaction: ${JSON.stringify(refused.reason.codes)}`;
  if (isTransportError(err)) return unreachable(chain.network.rpcUrl, "the step was not sent");
  if (err instanceof Error) return err.message;
  return JSON.stringify(err);
}

/** Prints where the run stopped and why, and exits with the code for it. */
async function stop(err: unknown): Promise<never> {
  const name = STEPS[run.step - 1];
  const where =
    name === undefined
      ? "stopped before step 1"
      : `stopped at step ${run.step} of ${STEPS.length} (${name})`;
  // A fee over the maximum is testnet's doing only when its rent price says so.
  const fee = feeOverMaximum(err);
  const price = fee === null ? null : await rentPrice(chain).catch(() => null);
  const rent =
    fee !== null && price !== null && rentIsHigh(price) ? rentLines(fee, price, run.bought) : null;
  const onChain =
    run.landed.length === 0
      ? "nothing of this run is on testnet yet"
      : `the ${run.landed.length} transaction(s) above are on testnet and their links work${run.camp ? `; camp ${run.camp}` : ""}`;
  const failed =
    run.failed.length === 0
      ? []
      : [`failed and tried again: ${run.failed.map((h) => link(h)).join(", ")}`];
  process.stderr.write(
    [
      "",
      `${where}: ${rent === null ? causeOf(err) : "testnet storage is too expensive right now"}`,
      ...(rent ?? []),
      ...(fee !== null && rent === null
        ? ["testnet's rent price could not be read or is not high enough to explain this fee"]
        : []),
      onChain,
      ...failed,
      rent === null
        ? "the testnet is shared and its public servers are busy at times: run npm run demo again (new keys each run)"
        : `run npm run demo again when testnet's rent price has come down (exit code ${EXIT_RENT})`,
      ...(process.env["DEBUG"] && err instanceof Error && err.stack ? [err.stack] : []),
      "",
    ].join("\n"),
  );
  process.exit(rent === null ? 1 : EXIT_RENT);
}

main().catch(stop);
