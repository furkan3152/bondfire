/**
 * The whole Bondfire flow on testnet, with throwaway keys and no secret:
 *
 *   npx tsx scripts/demo.ts
 *
 * 1. A new camp seed (24 words) and its keys: ML-DSA-65, LMS, entry wallet.
 * 2. Friendbot plays the exchange: it funds the entry wallet with XLM.
 * 3. The entry wallet adds the USDC trustline and converts XLM to real
 *    testnet USDC on the DEX.
 * 4. The camp is deployed through the factory with both proofs of
 *    possession, and the USDC is swept into it.
 * 5. The owner grants a keeper's pass (rule 0: ML-DSA-65 + LMS).
 * 6. The keeper buys pUSTRY through the pool, signed by its ML-DSA key and
 *    bounded by the spending limit and the swap guard.
 * 7. Rogue keeper: five out-of-bounds requests, each rejected by the
 *    contracts in simulation with its error code.
 * 8. Take out: the owner moves the pUSTRY to the entry wallet, which sells
 *    it on the pool and sends XLM on with a memo.
 *
 * Every transaction hash is printed with an explorer link.
 */
import { readFileSync } from "node:fs";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import {
  SimulationError,
  agentSigner,
  calls,
  deployCamp,
  minOutFloor,
  nextLeaf,
  ownerSigner,
  prepareCampCall,
  submitCampCall,
  type CampConfig,
} from "../packages/core/src/camp.ts";
import { Chain, NETWORKS } from "../packages/core/src/chain.ts";
import {
  campSalt,
  entryKeypair,
  mlDsaKeyHash,
  newSeed,
  ownerLms,
  ownerMlDsa,
  seedToWords,
} from "../packages/core/src/keys.ts";
import { addr, i128, u128, u32 } from "../packages/core/src/scval.ts";
import { signVaultEntry } from "../packages/core/src/auth.ts";
import { mlDsaSigData } from "../packages/core/src/keys.ts";

const UNIT = 10_000_000n;
const config = JSON.parse(
  readFileSync(new URL("../config/testnet.json", import.meta.url), "utf8"),
) as {
  contracts: { factory: string; mldsaVerifier: string; lmsVerifier: string };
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

const chain = new Chain(NETWORKS.testnet);
const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const say = (step: string, detail = "") =>
  process.stdout.write(`${step}${detail ? `  ${detail}` : ""}\n`);
const usd = (n: bigint) => (Number(n) / 1e7).toFixed(2);

async function classic(source: Keypair, ops: ReturnType<typeof Operation.payment>[], memo?: Memo) {
  const account = await chain.horizon.loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: chain.network.passphrase,
  }).setTimeout(120);
  for (const op of ops) builder.addOperation(op);
  if (memo) builder.addMemo(memo);
  const tx = builder.build();
  tx.sign(source);
  // Horizon's submitTransaction runs the SEP-29 memo-required check.
  return (await chain.horizon.submitTransaction(tx)).hash;
}

async function balance(token: string, holder: string): Promise<bigint> {
  return (await chain.read(token, "balance", [addr(holder)])) as bigint;
}

async function main(): Promise<void> {
  // The testnet is reset from time to time; the deployment must exist.
  try {
    await chain.rpc.getContractWasmByContractId(camp.factory);
  } catch {
    throw new Error(
      `the factory in config/testnet.json is not on testnet (testnet reset?): run npm run deploy:testnet`,
    );
  }

  // 1. Keys.
  const seed = newSeed();
  const words = seedToWords(seed);
  say("camp words", `${words.slice(0, 3).join(" ")} … (24 words, shown once)`);
  const keys = { mldsa: ownerMlDsa(seed, "testnet"), lms: ownerLms(seed, "testnet") };
  const entry = entryKeypair(seed, "testnet");
  say("entry wallet", entry.publicKey());

  // 2. Friendbot plays the exchange.
  await chain.friendbot(entry.publicKey());
  say("friendbot plays the exchange", "10,000 testnet XLM to the entry wallet");

  // 3. Trustline and conversion to real testnet USDC.
  const usdcAsset = new Asset("USDC", config.assets.usdcIssuer);
  const quote = (await chain.horizon.strictSendPaths(Asset.native(), "30", [usdcAsset]).call())
    .records[0];
  if (quote === undefined) throw new Error("no XLM -> USDC path on the testnet DEX");
  const convertHash = await classic(entry, [
    Operation.changeTrust({ asset: usdcAsset }),
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: "30",
      destination: entry.publicKey(),
      destAsset: usdcAsset,
      destMin: (Number(quote.destination_amount) * 0.99).toFixed(7),
      path: [],
    }),
  ]);
  say("converted XLM to USDC", link(convertHash));

  // 4. Deploy the camp (proofs of possession with LMS leaf 0) and sweep.
  const salt = campSalt(seed, "testnet");
  const { camp: vault, result: deployed } = await deployCamp(
    chain,
    entry,
    camp.factory,
    keys,
    salt,
  );
  say("camp deployed", `${vault}  ${link(deployed.hash)}`);
  const usdcHeld = await balance(camp.usdc, entry.publicKey());
  const sweep = await chain.invoke(entry, camp.usdc, "transfer", [
    addr(entry.publicKey()),
    addr(vault),
    i128(usdcHeld),
  ]);
  say("swept into the camp", `${usd(usdcHeld)} USDC  ${link(sweep.hash)}`);

  // 5. Keeper's pass, signed under rule 0 with both owner keys.
  const agent = ml_dsa65.keygen(crypto.getRandomValues(new Uint8Array(32)));
  const reserves = (await chain.read(camp.pool, "get_reserves")) as bigint[];
  const spot = ((reserves[camp.usdcIdx] ?? 0n) * UNIT) / (reserves[camp.ustryIdx] ?? 1n);
  const maxPrice = (spot * 103n) / 100n;
  const weekly = 20n * UNIT;
  const latest = (await chain.rpc.getLatestLedger()).sequence;
  const validUntil = latest + 120_960;
  const grantLeaf = await nextLeaf(chain, vault);
  const grant = await submitCampCall(
    chain,
    entry,
    calls.grantKeeper(vault, mlDsaKeyHash(agent.publicKey), weekly, maxPrice, validUntil),
    vault,
    ownerSigner(chain, camp, keys, grantLeaf),
  );
  say(
    "keeper's pass granted",
    `${usd(weekly)} USDC a week, ceiling ${usd(maxPrice)}, LMS leaf ${grantLeaf}  ${link(grant.hash)}`,
  );
  const keeper = (await chain.read(vault, "keeper")) as { buy_rule: number; pay_rule: number };
  const rules = { buy: keeper.buy_rule, pay: keeper.pay_rule };

  // 6. A keeper buy, paid by a separate fee account.
  const feePayer = Keypair.random();
  await chain.friendbot(feePayer.publicKey());
  const amount = 10n * UNIT;
  const outMin = minOutFloor(amount, maxPrice);
  const buy = await submitCampCall(
    chain,
    feePayer,
    calls.swap(camp, vault, camp.usdcIdx, camp.ustryIdx, amount, outMin),
    vault,
    agentSigner(chain, camp, agent, rules),
  );
  const ustryBought = await balance(camp.ustry, vault);
  say(
    "keeper buy",
    `${usd(amount)} USDC -> ${usd(ustryBought)} pUSTRY (ML-DSA agent key)  ${link(buy.hash)}`,
  );

  // 7. Rogue keeper: each request is outside the pass and must be refused
  // by the contracts, with the error code the rule implies.
  const agentAlone =
    (rule: number) =>
    async (e: Parameters<ReturnType<typeof agentSigner>>[0], latestLedger: number) =>
      signVaultEntry(e, {
        networkPassphrase: chain.network.passphrase,
        expirationLedger: latestLedger + 12,
        ruleIds: [rule],
        sign: (digest) => [
          {
            verifier: camp.mldsaVerifier,
            keyData: mlDsaKeyHash(agent.publicKey),
            sigData: mlDsaSigData(agent, digest),
          },
        ],
      });
  const signBuy = agentSigner(chain, camp, agent, rules);
  const fee = feePayer.publicKey();
  // A contract the agent might try to pay: the factory (not the pool).
  const elsewhere = camp.factory;
  const attacks: [string, number, () => ReturnType<typeof prepareCampCall>][] = [
    [
      "spend over the weekly limit",
      3221,
      () =>
        prepareCampCall(
          chain,
          fee,
          calls.swap(
            camp,
            vault,
            camp.usdcIdx,
            camp.ustryIdx,
            11n * UNIT,
            minOutFloor(11n * UNIT, maxPrice),
          ),
          vault,
          signBuy,
        ),
    ],
    [
      "buy below the price floor",
      5205,
      () =>
        prepareCampCall(
          chain,
          fee,
          calls.swap(camp, vault, camp.usdcIdx, camp.ustryIdx, 2n * UNIT, 1n),
          vault,
          signBuy,
        ),
    ],
    [
      "sell the bonds instead of buying",
      3002,
      () =>
        prepareCampCall(
          chain,
          fee,
          calls.swap(camp, vault, camp.ustryIdx, camp.usdcIdx, UNIT, 1n),
          vault,
          signBuy,
        ),
    ],
    [
      "send USDC somewhere else",
      5202,
      () =>
        prepareCampCall(
          chain,
          fee,
          calls.transfer(camp.usdc, vault, elsewhere, 2n * UNIT),
          vault,
          agentAlone(rules.pay),
        ),
    ],
    [
      "take the bonds",
      3002,
      () =>
        prepareCampCall(
          chain,
          fee,
          calls.transfer(camp.ustry, vault, elsewhere, 1n),
          vault,
          agentAlone(rules.pay),
        ),
    ],
  ];
  for (const [name, expected, attempt] of attacks) {
    try {
      await attempt();
      throw new Error(`rogue keeper: "${name}" was NOT rejected`);
    } catch (err) {
      if (!(err instanceof SimulationError)) throw err;
      if (err.contractCode !== expected) {
        throw new Error(
          `rogue keeper: "${name}" rejected with ${err.contractCode ?? err.detail}, expected ${expected}`,
          { cause: err },
        );
      }
      say("rogue keeper rejected", `${name}: Error(Contract, #${expected})`);
    }
  }

  // 8. Take out: camp -> entry wallet (owner, rule 0), sell, send with a memo.
  const takeLeaf = await nextLeaf(chain, vault);
  const takeOut = await submitCampCall(
    chain,
    entry,
    calls.transfer(camp.ustry, vault, entry.publicKey(), ustryBought),
    vault,
    ownerSigner(chain, camp, keys, takeLeaf),
  );
  say(
    "taken out to the entry wallet",
    `${usd(ustryBought)} pUSTRY, LMS leaf ${takeLeaf}  ${link(takeOut.hash)}`,
  );
  const sellQuote = (await chain.read(camp.pool, "estimate_swap", [
    u32(camp.ustryIdx),
    u32(camp.usdcIdx),
    u128(ustryBought),
  ])) as bigint;
  const sale = await chain.invoke(entry, camp.pool, "swap", [
    addr(entry.publicKey()),
    u32(camp.ustryIdx),
    u32(camp.usdcIdx),
    u128(ustryBought),
    u128((sellQuote * 995n) / 1000n),
  ]);
  say(
    "sold in the entry wallet",
    `${usd(ustryBought)} pUSTRY -> about ${usd(sellQuote)} USDC  ${link(sale.hash)}`,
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
  say("sent to an exchange-like account", `100 XLM with memo 424242  ${link(send)}`);
  say("done", `camp ${vault}, LMS mark now ${await nextLeaf(chain, vault)}`);
}

main().catch((err: unknown) => {
  process.stderr.write(
    `demo failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
