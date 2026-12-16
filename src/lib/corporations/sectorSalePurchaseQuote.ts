import type { CorporateSector } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { sectorFxSpreadBetween } from "@/lib/currency/sectorFxSpread";

type ConstructionFinancing = NonNullable<CorporateSector["constructionFinancing"]>;

/**
 * Whether a listing settles through the secured construction sale. The buy
 * route branches on the site's own claim, and not every listing path stamps
 * `forSale.pledged`, so the quote shown to the buyer derives the branch from
 * the claim as well. Both sides must agree, or the quoted total can never
 * equal the figure the purchase checks.
 */
export function settlesThroughSecuredSale(
  claim: Pick<ConstructionFinancing, "loanFunded" | "status"> | null | undefined
): boolean {
  return claim?.loanFunded === true && (claim.status === "building" || claim.status === "released");
}

/** The rounded FX spread a secured sale charges, in the buyer's currency. */
export function securedSaleFeeLocal(input: {
  priceAnchor: number;
  buyerCurrency: CurrencyCode | null | undefined;
  securedCurrency: CurrencyCode | null | undefined;
  buyerRate: number;
}): number {
  const spread = sectorFxSpreadBetween(
    input.buyerCurrency,
    input.securedCurrency,
    input.priceAnchor
  ).spreadAnchor;
  return Math.round(spread * input.buyerRate);
}

/**
 * What a secured sale debits the buyer: the base price at the buyer's rate plus
 * the rounded spread. The base stays unrounded, matching the settled debit, so
 * a quote built here equals the total the buy route compares against.
 */
export function securedSaleBuyerCostLocal(input: {
  priceAnchor: number;
  buyerCurrency: CurrencyCode | null | undefined;
  securedCurrency: CurrencyCode | null | undefined;
  buyerRate: number;
}): number {
  return input.priceAnchor * input.buyerRate + securedSaleFeeLocal(input);
}
