/**
 * Creates the labelled testnet "exchange" that receives a take-out (SPEC 5.4,
 * step 6): a friendbot-funded account that sets SEP-29
 * `config.memo_required`, so a send without a memo is refused by wallets
 * and Horizon's memo check. Records it in config/testnet.json.
 *
 *   npx tsx scripts/testnet-exchange.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { BASE_FEE, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

import { Chain, NETWORKS } from "../packages/core/src/chain.ts";

const file = new URL("../config/testnet.json", import.meta.url);
const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const chain = new Chain(NETWORKS.testnet);
const exchange = Keypair.random();
await chain.friendbot(exchange.publicKey());
const account = await chain.horizon.loadAccount(exchange.publicKey());
const tx = new TransactionBuilder(account, {
  fee: BASE_FEE,
  networkPassphrase: chain.network.passphrase,
})
  .addOperation(Operation.manageData({ name: "config.memo_required", value: "1" }))
  .setTimeout(120)
  .build();
tx.sign(exchange);
await chain.horizon.submitTransaction(tx);
config["exchange"] = {
  address: exchange.publicKey(),
  label: "Practice exchange (testnet, memo required)",
};
writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
process.stdout.write(`practice exchange ${exchange.publicKey()} (memo required)\n`);
