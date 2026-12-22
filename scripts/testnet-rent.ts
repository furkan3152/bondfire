/**
 * When testnet's stored contract state passes the size the network aims at,
 * the protocol raises the rent price steeply for everyone. Above about 260
 * times the usual price, a camp's first buy needs a fee over the most any
 * transaction can offer (a uint32 of stroops, 429.4967295 XLM), so it cannot
 * be sent at all. It happened on 22 Dec 2026 (docs/COSTS.md). `npm run demo`
 * tells this case apart from a failure of the code.
 */
import { toDecimal } from "../packages/core/src/entry/units.ts";
import { txLink } from "./cli.ts";
import { rentFeePerKb, type RentPrice } from "./mainnet-estimate.ts";
import { RECORDED } from "./recorded.ts";

/** Exit code of a run stopped by testnet's rent price (`EX_TEMPFAIL`: try again later). */
export const EXIT_RENT = 75;

/** The most a transaction can offer, in stroops. */
const MAX_FEE = 4_294_967_295n;

/** How many times the price at the target state size counts as very expensive. */
const HIGH_RENT_FACTOR = 100n;

/** stellar-sdk's refusal to build a contract call whose fee does not fit; "Got" is the fee. */
const OVER_MAXIMUM =
  /^Total fee \(.*resourceFee\) exceeds the maximum uint32 value \(\d+\)\. Got (\d+)\b/;

/** The fee in stroops a contract call needed when it was over the maximum, else null. */
export function feeOverMaximum(error: unknown): bigint | null {
  const m = error instanceof Error ? OVER_MAXIMUM.exec(error.message) : null;
  const fee = m?.[1] === undefined ? null : BigInt(m[1]);
  return fee !== null && fee > MAX_FEE ? fee : null;
}

/**
 * True when the network's own settings show a very high rent price. Without
 * it a fee over the maximum is a fault to look into, not testnet's price.
 */
export function rentIsHigh(price: RentPrice): boolean {
  return rentFeePerKb(price) >= HIGH_RENT_FACTOR * price.high;
}

const gb = (bytes: bigint) =>
  `${bytes / 10n ** 9n}.${`${(bytes % 10n ** 9n) / 10n ** 7n}`.padStart(2, "0")} GB`;

/** What a reader needs to know when a step's fee was over the maximum because of rent. */
export function rentLines(fee: bigint, price: RentPrice, bought: boolean): string[] {
  const perKb = rentFeePerKb(price);
  return [
    bought
      ? "the keeper buy above was made; the step after it was not"
      : "THE KEEPER BUY WAS NOT MADE in this run",
    "testnet storage is temporarily very expensive for everyone; this is not a failure of the code",
    `the step needed a fee of up to ${toDecimal(fee)} XLM, and no transaction can offer more than ${toDecimal(MAX_FEE)}; it was not sent`,
    `rent is ${perKb} stroops per KB now, ${perKb / price.high} times the price at the state size testnet aims at (${gb(price.stateSize)} stored, target ${gb(price.target)})`,
    "the same flow, recorded on testnet on 22 Dec 2026 before the price rose:",
    `  camp deployed          ${txLink("testnet", RECORDED.campDeploy)}`,
    `  keeper's pass granted  ${txLink("testnet", RECORDED.ownerGrant)}`,
    `  keeper buy             ${txLink("testnet", RECORDED.keeperBuy)}`,
    `  taken out              ${txLink("testnet", RECORDED.ownerTakeOut)}`,
    '  more in docs/DEPLOYMENTS.md, "Transactions on record"; npm run proof reads them back',
  ];
}
