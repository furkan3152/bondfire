/**
 * Loaded after the gift page's first paint: asks this network's factory
 * whether the link's address is a camp it made (`is_vault`), by a
 * read-only simulation. Nothing is signed or sent.
 */
import { Address } from "@stellar/stellar-sdk";
import { Chain, NETWORKS } from "@bondfire/core";

import { DEPLOYMENT, NETWORK } from "../env.ts";

export async function isBondfireCamp(camp: string): Promise<boolean> {
  const chain = new Chain(NETWORKS[NETWORK]);
  const made = await chain.read(DEPLOYMENT.contracts.factory, "is_vault", [
    new Address(camp).toScVal(),
  ]);
  return made === true;
}
