import { describe, expect, it } from "vitest";
import {
  computeNppListingFloor,
  effectiveNppListingPrice,
  isRepriceableNppListing,
  NPP_DISTRESSED_LISTING_BOOK_DISCOUNT,
} from "./nppListingFloor";

const nppSeller = {
  ceoType: "npp" as const,
  liquidCurrencyCode: "USD" as const,
  countryId: "US" as const,
};

const baseListing = {
  listedAt: new Date("2026-12-20T00:00:00Z"),
  listedTurn: 1000,
  priceAnchor: 317_000,
  suggestedPriceAnchor: 317_000,
  npvAnchor: 0,
};

describe("nppListingFloor", () => {
  it("only allows repricing private non-foreclosed NPP listings", () => {
    expect(isRepriceableNppListing(nppSeller, baseListing)).toBe(true);
    expect(isRepriceableNppListing({ ...nppSeller, ceoType: "character" }, baseListing)).toBe(
      false
    );
    expect(
      isRepriceableNppListing({ ...nppSeller, ownershipState: "stateOwned" }, baseListing)
    ).toBe(false);
    expect(isRepriceableNppListing(nppSeller, { ...baseListing, foreclosed: true })).toBe(false);
    expect(isRepriceableNppListing(nppSeller, undefined)).toBe(false);
  });

  it("reprices a frozen NPP listing upward when realized earnings rebound", () => {
    const sector = {
      forSale: baseListing,
      revenue: 5_000_000,
      realizedRevenue: 5_000_000,
      effectiveProfitMargin: 20,
      profitMargin: 20,
      currentGrowthCost: 0,
      countryId: "US" as const,
      capacityBookAnchor: 500_000,
    };

    const floor = computeNppListingFloor({
      sector,
      seller: nppSeller,
      hostFxRate: 1,
      plantsEnabled: true,
    });
    const result = effectiveNppListingPrice({
      seller: nppSeller,
      sector,
      hostFxRate: 1,
      plantsEnabled: true,
    });

    expect(floor.earningsPriceAnchor).toBeGreaterThan(baseListing.priceAnchor);
    expect(result.repriced).toBe(true);
    expect(result.priceAnchor).toBe(floor.earningsPriceAnchor);
    expect(result.npvAnchor).toBe(floor.npvAnchor);
  });

  it("preserves the distressed book discount when a listed NPP sector is still losing money", () => {
    const sector = {
      forSale: {
        ...baseListing,
        priceAnchor: Math.round(500_000 * NPP_DISTRESSED_LISTING_BOOK_DISCOUNT),
      },
      revenue: 5_000_000,
      realizedRevenue: 5_000_000,
      effectiveProfitMargin: -10,
      profitMargin: 25,
      currentGrowthCost: 0,
      countryId: "US" as const,
      capacityBookAnchor: 500_000,
    };

    const result = effectiveNppListingPrice({
      seller: nppSeller,
      sector,
      hostFxRate: 1,
      plantsEnabled: true,
    });

    expect(result.repriced).toBe(false);
    expect(result.priceAnchor).toBe(325_000);
  });

  it("never lowers an existing higher asking price or touches player listings", () => {
    const highListing = { ...baseListing, priceAnchor: 999_999_999_999 };
    const nppResult = effectiveNppListingPrice({
      seller: nppSeller,
      sector: {
        forSale: highListing,
        revenue: 1_000_000,
        realizedRevenue: 1_000_000,
        effectiveProfitMargin: 10,
        profitMargin: 10,
        currentGrowthCost: 0,
        countryId: "US" as const,
        capacityBookAnchor: 500_000,
      },
      hostFxRate: 1,
      plantsEnabled: true,
    });
    expect(nppResult.repriced).toBe(false);
    expect(nppResult.priceAnchor).toBe(highListing.priceAnchor);

    const playerResult = effectiveNppListingPrice({
      seller: { ...nppSeller, ceoType: "character" },
      sector: {
        forSale: baseListing,
        revenue: 50_000_000,
        realizedRevenue: 50_000_000,
        effectiveProfitMargin: 30,
        profitMargin: 30,
        currentGrowthCost: 0,
        countryId: "US" as const,
        capacityBookAnchor: 500_000,
      },
      hostFxRate: 1,
      plantsEnabled: true,
    });
    expect(playerResult.repriced).toBe(false);
    expect(playerResult.priceAnchor).toBe(baseListing.priceAnchor);
  });
});
