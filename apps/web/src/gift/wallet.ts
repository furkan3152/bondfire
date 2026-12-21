/**
 * Loaded only after `Connect a wallet`: Stellar Wallets Kit 2.8.0 with the
 * Albedo, xBull, Varial and MetaMask modules. WalletConnect is not enabled
 * (no Reown project ID is configured).
 */
import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit/sdk";
import { AlbedoModule } from "@creit.tech/stellar-wallets-kit/modules/albedo";
import { MetaMaskModule } from "@creit.tech/stellar-wallets-kit/modules/metamask";
import { VarialModule } from "@creit.tech/stellar-wallets-kit/modules/varial";
import { xBullModule } from "@creit.tech/stellar-wallets-kit/modules/xbull";
import { Networks as KitNetworks } from "@creit.tech/stellar-wallets-kit/types";
import {
  Address,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import { Chain, NETWORKS } from "@bondfire/core";

import { DEPLOYMENT, IS_TESTNET, NETWORK } from "../env.ts";

let ready = false;

/** Where a gift is: the wallet is asked to sign, then the signed transaction is sent. */
export type GiftStep = "signing" | "sending";

export async function sendGift(
  camp: string,
  amount: bigint,
  /** On "sending", `hash` is the signed transaction's hash, known before it is sent. */
  onStep: (step: GiftStep, hash?: string) => void,
): Promise<string> {
  const chain = new Chain(NETWORKS[NETWORK]);
  const passphrase = chain.network.passphrase;
  if (!ready) {
    StellarWalletsKit.init({
      network: IS_TESTNET ? KitNetworks.TESTNET : KitNetworks.PUBLIC,
      modules: [new AlbedoModule(), new xBullModule(), new VarialModule(), new MetaMaskModule()],
    });
    ready = true;
  }
  const { address } = await StellarWalletsKit.authModal();
  // A plain USDC transfer from the friend's account to the camp address.
  const account = await chain.rpc.getAccount(address);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(
      Operation.invokeContractFunction({
        contract: DEPLOYMENT.assets.usdc,
        function: "transfer",
        args: [
          new Address(address).toScVal(),
          new Address(camp).toScVal(),
          nativeToScVal(amount, { type: "i128" }),
        ],
      }),
    )
    .setTimeout(120)
    .build();
  // Simulated and assembled with the instruction margin every Bondfire transaction declares
  // (packages/core assembleWithMargin), so a slightly costlier run on chain does not fail.
  const prepared = await chain.prepare(tx);
  onStep("signing");
  const { signedTxXdr } = await StellarWalletsKit.signTransaction(prepared.toXdr(), {
    networkPassphrase: passphrase,
    address,
  });
  const signed = TransactionBuilder.fromXdr(signedTxXdr, passphrase);
  const hash = Array.from(signed.hash(), (b) => b.toString(16).padStart(2, "0")).join("");
  onStep("sending", hash);
  return (await chain.send(signed as Parameters<Chain["send"]>[0])).hash;
}
