/**
 * Sends the XLM left on the mainnet deployer account back to its owner,
 * after the deployment:
 *
 *   npx tsx scripts/return-xlm.ts --to <G or M address> (--memo <memo> | --no-memo) [--confirm]
 *
 * One classic payment of everything above the account's minimum balance
 * (1 XLM) and the fee. A memo is required unless `--no-memo` says there is
 * none, and an account that asks for one (SEP-29) refuses a send without
 * it. Without `--confirm` it reads the balance and sends nothing; it needs
 * the deployer's key either way, only to know the account.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Account, Asset, Operation, StrKey, type Keypair } from "@stellar/stellar-sdk";

import {
  CLASSIC_TX_FEE,
  Chain,
  NETWORKS,
  availableXlm,
  checkMemoRequired,
  entryAccountFromHorizon,
  isMuxedAddress,
  memoRequiredFromData,
  parseExchangeMemo,
  toDecimal,
  toSdkMemo,
  type ExchangeMemo,
} from "../packages/core/src/index.ts";
import { txLink } from "./cli.ts";
import { mainnetDeployerKey } from "./deploy-mainnet.ts";

export const USAGE =
  "usage: npx tsx scripts/return-xlm.ts --to <G or M address> (--memo <memo> | --no-memo) [--confirm]";

export interface ReturnOptions {
  to: string;
  memo: ExchangeMemo;
  confirm: boolean;
}

/** Throws the usage, or what is wrong with the address or the memo. */
export function parseReturnArgs(argv: string[]): ReturnOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      to: { type: "string" },
      memo: { type: "string" },
      "no-memo": { type: "boolean", default: false },
      confirm: { type: "boolean", default: false },
    },
  });
  const to = values.to?.trim();
  if (to === undefined || (values.memo !== undefined && values["no-memo"])) throw new Error(USAGE);
  if (!StrKey.isValidEd25519PublicKey(to) && !StrKey.isValidMed25519PublicKey(to)) {
    throw new Error("--to is not a valid Stellar address");
  }
  const memo = parseExchangeMemo(values.memo ?? "", values["no-memo"], isMuxedAddress(to));
  return { to, memo, confirm: values.confirm };
}

/** Pays everything `key`'s account can spare to `o.to`; null in a dry run. */
export async function returnXlm(
  chain: Chain,
  key: Keypair,
  o: ReturnOptions,
  out: (line: string) => void,
): Promise<string | null> {
  const loaded = await chain.horizon.loadAccount(key.publicKey());
  const amount = availableXlm(entryAccountFromHorizon(loaded)) - CLASSIC_TX_FEE;
  if (amount <= 0n) throw new Error(`${key.publicKey()} has no XLM to spare`);
  if (!isMuxedAddress(o.to)) {
    const target = await chain.horizon.loadAccount(o.to);
    checkMemoRequired(o.memo, false, memoRequiredFromData(target.data_attr));
  }
  out(`from        ${key.publicKey()}`);
  out(`to          ${o.to}, memo ${o.memo.type === "none" ? "none" : o.memo.value}`);
  out(
    `amount      ${toDecimal(amount)} XLM; the rest is the account's minimum balance and the fee`,
  );
  if (!o.confirm) {
    out("dry run: nothing was signed or sent. Add --confirm to send.");
    return null;
  }
  const builder = (
    await chain.builder(new Account(loaded.accountId(), loaded.sequenceNumber()), "classic")
  ).addOperation(
    Operation.payment({ destination: o.to, asset: Asset.native(), amount: toDecimal(amount) }),
  );
  const memo = toSdkMemo(o.memo);
  if (memo !== undefined) builder.addMemo(memo);
  const tx = builder.build();
  tx.sign(key);
  const { hash } = await chain.horizon.submitTransaction(tx);
  out(`sent        ${txLink(chain.network.name, hash)}`);
  return hash;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = async () => {
    const options = parseReturnArgs(process.argv.slice(2));
    await returnXlm(new Chain(NETWORKS.mainnet), mainnetDeployerKey(), options, (line) =>
      process.stdout.write(`${line}\n`),
    );
  };
  run().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
