/**
 * Take out (decision 28, I15, I19) as pure planning steps.
 *
 * `Take out` always moves money from the camp to the user's own entry
 * account: USTRY with one rule-0 signature, USDC fuel with another (a
 * take-out of both takes two signatures and the sheet says so). `As USDC`
 * then sells the USTRY in the entry wallet, with no further tap, at or above
 * the minimum the sheet showed and the owner signed:
 *
 *   minimum = max(NAV x 0.995, quote x 0.995) at sheet time
 *
 * (on testnet, with no USTRY feed, quote x 0.995). If the price is lower,
 * or NAV is unavailable on mainnet, nothing is sold: the USTRY stays in the
 * entry wallet and the sheet offers `Hold to sell at $X`, which needs an
 * explicit tap and uses $X as the minimum.
 */
import type { EntryNetwork } from "./funding.ts";
import { POOL_OFF_PERCENT } from "./price.ts";
import { UNIT, maxBig } from "./units.ts";

/** The sale minimum is 99.5% of a price, in per mille. */
export const SALE_MIN_PERMILLE = 995n;

/** `value x 0.995`, rounded down. */
export function saleFloor(value: bigint): bigint {
  if (value < 0n) throw new Error("negative amount");
  return (value * SALE_MIN_PERMILLE) / 1000n;
}

/** The sale minimum of the sheet, or why there is none. */
export type SaleMinimum =
  | { atLeast: bigint; source: "nav" | "quote" }
  | { atLeast: null; reason: "navUnavailable" | "noQuote" };

/**
 * The sale minimum shown on the sheet.
 * @param bonds USTRY to sell, base units
 * @param quote pool or path quote for selling `bonds` to USDC, base units; null if unknown
 * @param nav NAV in USDC per USTRY (7 decimals) when the feed is fresh; else null
 */
export function saleMinimum(
  network: EntryNetwork,
  bonds: bigint,
  quote: bigint | null,
  nav: bigint | null,
): SaleMinimum {
  if (network === "testnet") {
    return quote === null
      ? { atLeast: null, reason: "noQuote" }
      : {
          atLeast: saleFloor(quote),
          source: "quote",
        };
  }
  if (nav === null) return { atLeast: null, reason: "navUnavailable" };
  const atNav = saleFloor((bonds * nav) / UNIT);
  if (quote === null) return { atLeast: atNav, source: "nav" };
  const atQuote = saleFloor(quote);
  return atQuote > atNav
    ? { atLeast: atQuote, source: "quote" }
    : { atLeast: atNav, source: "nav" };
}

/** What the `Take out` sheet showed and the owner signs. */
export interface TakeOutPlan {
  /** USTRY that leaves the camp, base units. */
  bonds: bigint;
  /** USDC fuel that leaves the camp, base units. */
  fuel: bigint;
  /** `As USDC`: the USTRY is sold in the entry wallet. */
  sell: boolean;
  /** The sale minimum shown; null when nothing is sold without a tap. */
  atLeast: bigint | null;
  /** Why there is no minimum, when there is none and `sell` is set. */
  noMinimum: "navUnavailable" | "noQuote" | null;
  /** Owner signatures (LMS leaves) the take-out uses: one per asset. */
  signatures: number;
  /**
   * What the issuer's freeze keeps in the camp: USTRY and USDC the plan
   * leaves behind, base units. The other asset is still taken out.
   */
  frozen: { bonds: bigint; fuel: bigint };
}

/** The take-out was refused before anything was signed. */
export class TakeOutError extends Error {
  constructor(readonly reason: "nothing" | "frozen" | "campChanged") {
    super(
      {
        nothing: "The camp holds nothing to take out. Nothing was signed.",
        frozen: "The issuer has frozen this money. It cannot be moved now. Nothing was signed.",
        campChanged: "The camp holds less than the sheet showed. Nothing was signed.",
      }[reason],
    );
  }
}

/** The sheet's plan for taking out `bonds` and `fuel`; `frozen` stays in the camp. */
export function planTakeOut(p: {
  bonds: bigint;
  fuel: bigint;
  asUsdc: boolean;
  minimum: SaleMinimum;
  frozen?: { bonds: bigint; fuel: bigint };
}): TakeOutPlan {
  const frozen = p.frozen ?? { bonds: 0n, fuel: 0n };
  if (p.bonds < 0n || p.fuel < 0n) throw new Error("negative amount");
  if (p.bonds === 0n && p.fuel === 0n) {
    throw new TakeOutError(frozen.bonds > 0n || frozen.fuel > 0n ? "frozen" : "nothing");
  }
  const sell = p.asUsdc && p.bonds > 0n;
  return {
    bonds: p.bonds,
    fuel: p.fuel,
    sell,
    atLeast: sell ? p.minimum.atLeast : null,
    noMinimum: sell && p.minimum.atLeast === null ? p.minimum.reason : null,
    signatures: (p.bonds > 0n ? 1 : 0) + (p.fuel > 0n ? 1 : 0),
    frozen,
  };
}

/**
 * Checked right before the first signature: the camp must still hold what
 * the sheet showed. A smaller balance refuses; nothing more than the sheet
 * showed ever leaves.
 */
export function checkTakeOut(plan: TakeOutPlan, liveBonds: bigint, liveFuel: bigint): void {
  if (liveBonds < plan.bonds || liveFuel < plan.fuel) throw new TakeOutError("campChanged");
}

/** What the entry wallet does with taken-out USTRY at the current quote. */
export type SaleDecision =
  | { sell: true; outMin: bigint }
  /** Kept as USTRY; `offer` is the `Hold to sell at $X` minimum, null without a quote. */
  | { sell: false; offer: bigint | null };

/**
 * Sells only at or above the signed minimum, with the minimum itself as
 * `destMin` / `out_min`; otherwise keeps the USTRY and offers the current
 * quote less 0.5%.
 */
export function saleDecision(atLeast: bigint | null, quoteNow: bigint | null): SaleDecision {
  if (atLeast !== null && atLeast > 0n && quoteNow !== null && quoteNow >= atLeast) {
    return { sell: true, outMin: atLeast };
  }
  const offer = quoteNow === null ? null : saleFloor(quoteNow);
  return { sell: false, offer: offer === null || offer === 0n ? null : offer };
}

/** A `Hold to sell at $X` offer: exactly these bonds, for at least $X. */
export interface SaleOffer {
  /** USTRY the offer was priced for, base units. */
  bonds: bigint;
  /** $X, the minimum of the explicit tap, base units. */
  atLeast: bigint;
}

/** The `Hold to sell at $X` offer for `bonds` at the current quote; null without one. */
export function saleOffer(bonds: bigint, quoteNow: bigint | null): SaleOffer | null {
  const d = saleDecision(null, quoteNow);
  return d.sell || d.offer === null ? null : { bonds, atLeast: d.offer };
}

/** `Hold to sell at $X` for the bonds in the entry wallet, as read now. */
export interface EntryBondOffer {
  /** Null when no market gives a price. */
  offer: SaleOffer | null;
  /** A market could not be read, so a better price may exist. */
  unread: boolean;
}

/**
 * What an offer's bonds are worth at `nav`, and whether its $X is more than
 * {@link POOL_OFF_PERCENT} under that; null without a fresh NAV. The owner
 * is told; selling below the NAV stays possible.
 */
export function offerAtNav(
  offer: SaleOffer,
  nav: bigint | null,
): { worth: bigint; below: boolean } | null {
  if (nav === null) return null;
  const worth = (offer.bonds * nav) / UNIT;
  return { worth, below: offer.atLeast * 100n < worth * (100n - POOL_OFF_PERCENT) };
}

/** The better of two route quotes; null when neither exists. */
export function bestQuote(a: bigint | null, b: bigint | null): bigint | null {
  if (a === null) return b;
  if (b === null) return a;
  return maxBig(a, b);
}
