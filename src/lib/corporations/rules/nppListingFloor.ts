import {
  NPV_ANNUAL_DISCOUNT_RATE,
  SECTOR_FOR_SALE_PRICE_FRACTION,
  TURNS_PER_DAY,
} from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { isNppAutoResolvableTarget } from "@/lib/corporations/commands/acquisitions/rules";
import { sectorDailyProfitAnchor } from "@/lib/corporations/sectorProfitBasis";
import { resolveSectorHostCurrencyCode } from "@/lib/currency/corporationCapital";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";

const GAME_DAYS_PER_YEAR = TURNS_PER_YEAR / TURNS_PER_DAY;

/** Asking-price discount to capacity book value when listing a distressed NPP sector. */
export const NPP_DISTRESSED_LISTING_BOOK_DISCOUNT = 0.65;

export type NppListingSellerLike = Pick<
  Corporation,
  "ceoType" | "caretakerCeo" | "countryOwnerId" | "ownershipState"
> & { countryId?: string | null; liquidCurrencyCode?: string | null };

export type NppListingSectorLike = Pick<
  CorporateSector,
  | "forSale"
  | "revenue"
  | "realizedRevenue"
  | "effectiveProfitMargin"
  | "profitMargin"
  | "currentGrowthCost"
  | "countryId"
  | "capacityBookAnchor"
>;

/**
 * Whether an existing listing belongs to a private NPP-run company and may be
 * repriced upward to keep pace with live earnings or capacity book value.
 * Foreclosed listings keep their court/lender price; state-owned firms keep
 * sovereign terms.
 */
export function isRepriceableNppListing(
  seller:
    | Pick<Corporation, "ceoType" | "caretakerCeo" | "countryOwnerId" | "ownershipState">
    | null
    | undefined,
  listing: CorporateSector["forSale"]
): boolean {
  if (!seller || !listing || listing.foreclosed === true) return false;
  if (isStateOwned(seller)) return false;
  return isNppAutoResolvableTarget(seller);
}

/**
 * Current fair listing floor for an NPP-owned sector: the higher of its
 * discounted capacity book value (preserving distressed exit liquidity for
 * losing sites) and its live realized-earnings asking price (so a rebounding
 * sector can never remain stuck at a stale fire-sale price).
 */
export function computeNppListingFloor(args: {
  sector: Omit<NppListingSectorLike, "forSale">;
  seller: { countryId?: string | null; liquidCurrencyCode?: string | null };
  hostFxRate: number;
  plantsEnabled: boolean;
  bookDiscount?: number;
}): { priceAnchor: number; npvAnchor: number; earningsPriceAnchor: number } {
  const {
    sector,
    seller,
    hostFxRate,
    plantsEnabled,
    bookDiscount = NPP_DISTRESSED_LISTING_BOOK_DISCOUNT,
  } = args;
  const { dailyProfitAnchor } = sectorDailyProfitAnchor(sector, {
    plantsEnabled,
    growthCost: { kind: "stored" },
    currencyCode: resolveSectorHostCurrencyCode(sector, seller),
    fxRate: hostFxRate,
  });
  const yearlyProfitAnchor = dailyProfitAnchor * GAME_DAYS_PER_YEAR;
  const npvAnchor =
    yearlyProfitAnchor > 0 ? Math.round(yearlyProfitAnchor / NPV_ANNUAL_DISCOUNT_RATE) : 0;
  const earningsPriceAnchor =
    npvAnchor > 0 ? Math.round(npvAnchor * SECTOR_FOR_SALE_PRICE_FRACTION) : 0;
  const book = Number.isFinite(sector.capacityBookAnchor)
    ? Math.max(0, sector.capacityBookAnchor as number)
    : 0;
  const bookFloor = book >= 1 ? Math.max(1, Math.round(book * bookDiscount)) : 0;
  return {
    priceAnchor: Math.max(earningsPriceAnchor, bookFloor),
    npvAnchor,
    earningsPriceAnchor,
  };
}

/**
 * Effective asking price for a listed sector. For private NPP non-foreclosed
 * listings, floors the asking price upward to current earnings or distressed
 * book value; never lowers an existing price and never alters player listings.
 */
export function effectiveNppListingPrice(args: {
  seller: NppListingSellerLike | null | undefined;
  sector: NppListingSectorLike;
  hostFxRate: number;
  plantsEnabled: boolean;
}): { priceAnchor: number; npvAnchor: number; repriced: boolean } {
  const listing = args.sector.forSale;
  const basePrice = listing?.priceAnchor ?? 0;
  const baseNpv = listing?.npvAnchor ?? 0;
  if (!listing || !isRepriceableNppListing(args.seller, listing)) {
    return { priceAnchor: basePrice, npvAnchor: baseNpv, repriced: false };
  }
  const floor = computeNppListingFloor({
    sector: args.sector,
    seller: args.seller!,
    hostFxRate: args.hostFxRate,
    plantsEnabled: args.plantsEnabled,
  });
  if (floor.priceAnchor > basePrice) {
    return {
      priceAnchor: floor.priceAnchor,
      npvAnchor: Math.max(baseNpv, floor.npvAnchor),
      repriced: true,
    };
  }
  return { priceAnchor: basePrice, npvAnchor: baseNpv, repriced: false };
}
