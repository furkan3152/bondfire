/**
 * The funding minimum `N` of `Add wood` (decision 27), computed per network:
 * 1 XLM base reserve + 0.5 XLM per entry trustline + `FEE_FLOAT` + the
 * measured camp deploy cost + the measured keeper-pass grant cost, rounded
 * up to a whole XLM.
 */
import { BASE_RESERVE, FEE_FLOAT } from "./reserve.ts";
import { UNIT, ceilDiv } from "./units.ts";

export type EntryNetwork = "testnet" | "mainnet";

/** Fees (inclusion, resources and rent) of the two owner transactions that N pays for, in stroops. */
export interface OwnerRent {
  deploy: bigint;
  grant: bigint;
  /** Where the figures come from. */
  source: string;
}

/**
 * - testnet: measured 21 Dec 2026 from the fee charged to the owner
 *   accounts of 16 consecutive `npm run demo` runs (read from Horizon):
 *   `factory.deploy` at most 0.1909250 XLM and the first `grant_keeper` at
 *   most 0.8819238 XLM. With these the app asks for 6 XLM.
 * - mainnet: an ESTIMATE, not a measurement: the mainnet dry run of
 *   21 Dec 2026 (`npx tsx scripts/deploy.ts --network mainnet`, read-only)
 *   priced the team camp's deploy at 0.5059 XLM and its grant at 2.3590 XLM
 *   (testnet rent scaled to mainnet rates). With these the app asks for
 *   8 XLM. To be replaced by the fees charged to the first mainnet camp.
 *
 * Not in N: the first call after the grant that changes the pass's spending
 * state pays its rent once, whoever comes first. A pass change signed
 * before any keeper buy was charged 1.0731620 XLM on testnet (transaction
 * 85e4c818...aa99b, 21 Dec, rent 1.0687126 XLM) and left an entry funded
 * with N at 3.85 XLM, under its reserve plus `FEE_FLOAT`; one signed after
 * a keeper buy was charged 0.0045965 XLM (bcef718c...c985). When the
 * keeper's buy comes first, its fee payer pays that rent (the first buy of
 * that camp, f687c043...d7f1, was charged 1.3087173 XLM).
 */
export const OWNER_RENT: Record<EntryNetwork, OwnerRent> = {
  testnet: { deploy: 1_909_250n, grant: 8_819_238n, source: "measured on testnet, 21 Dec 2026" },
  mainnet: {
    deploy: 5_059_000n,
    grant: 23_590_000n,
    source: "estimate from the mainnet dry run of 21 Dec 2026; not measured",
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
