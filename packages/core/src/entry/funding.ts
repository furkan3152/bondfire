/**
 * The funding minimum `N` of `Add wood` (decision 27), computed per network:
 * 1 XLM base reserve + 0.5 XLM per entry trustline + `FEE_FLOAT` + the
 * measured camp deploy cost + the measured keeper-pass grant cost, rounded
 * up to a whole XLM.
 */
import { BASE_RESERVE, FEE_FLOAT } from "./reserve.ts";
import { UNIT, ceilDiv } from "./units.ts";

export type EntryNetwork = "testnet" | "mainnet";

/** Maximum fees (inclusion, resources and rent) of the two owner transactions that N pays for, in stroops. */
export interface OwnerRent {
  deploy: bigint;
  grant: bigint;
  /** Where the figures come from. */
  source: string;
}

/**
 * The fee each transaction must be able to pay (its maximum fee): the
 * network charges about 13% less, but the account must hold the maximum
 * when it is signed.
 * - testnet: measured 21 Dec 2026 in the rehearsal against the mainnet
 *   pool's code (docs/MAINNET.md): `factory.deploy` b9e19a8f...bae8 was
 *   charged 0.2181920 XLM of at most 0.2514420, the first `grant_keeper`
 *   fa7cfd7e...2513 was charged 1.0103672 XLM of at most 1.1623486. Rent on
 *   testnet rises with its state size. With these the app asks for 6 XLM.
 *   That is testnet before its rent price rose steeply on 22 Dec
 *   (docs/COSTS.md). A pass there can now cost far more; friendbot gives
 *   10,000 XLM.
 * - mainnet: an ESTIMATE, not a measurement: the mainnet dry run of
 *   22 Dec 2026 (`npx tsx scripts/deploy.ts --network mainnet`, read-only)
 *   priced what the two rehearsal transactions wrote with the final
 *   contracts at mainnet's rent price: 0.3968 XLM for the deploy and
 *   0.5737 XLM for the grant.
 *   Here with 16% added, the share by which the maximum fee was above the
 *   charge in the rehearsal. With these the app asks for 7 XLM. To be
 *   replaced by the fees of the first mainnet camp.
 *
 * Not in N: a later change of the pass writes the pass's entries again
 * (about the grant's fee), and the first keeper buy, which its fee payer
 * pays.
 */
export const OWNER_RENT: Record<EntryNetwork, OwnerRent> = {
  testnet: { deploy: 2_514_420n, grant: 11_623_486n, source: "measured on testnet, 21 Dec 2026" },
  mainnet: {
    deploy: 4_603_000n,
    grant: 6_655_000n,
    source: "estimate from the mainnet dry run of 22 Dec 2026; not measured",
  },
};

/**
 * Classic trustlines the entry account needs: USDC on both networks, and
 * USTRY on mainnet (on testnet `pUSTRY` is a contract token and needs none).
 */
export function entryTrustlineCount(network: EntryNetwork): number {
  return network === "mainnet" ? 2 : 1;
}

/** The funding minimum N in base units, a whole number of XLM. */
export function fundingMinimum(network: EntryNetwork, rent = OWNER_RENT[network]): bigint {
  const reserve = 2n * BASE_RESERVE + BigInt(entryTrustlineCount(network)) * BASE_RESERVE;
  const total = reserve + FEE_FLOAT + rent.deploy + rent.grant;
  return ceilDiv(total, UNIT) * UNIT;
}

/** What `Add wood` shows before the camp exists: ready to deploy, or how much more to send. */
export type FundingProgress =
  { state: "waiting" } | { state: "short"; received: bigint; missing: bigint } | { state: "ready" };

export function fundingProgress(xlm: bigint, minimum: bigint): FundingProgress {
  if (xlm <= 0n) return { state: "waiting" };
  if (xlm < minimum) return { state: "short", received: xlm, missing: minimum - xlm };
  return { state: "ready" };
}
