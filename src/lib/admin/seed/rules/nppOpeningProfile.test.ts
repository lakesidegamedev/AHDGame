import { describe, expect, it } from "vitest";
import { revenuePerCapacityUnit } from "@/lib/constants/capacityEconomy";
import { DEFAULT_PROFIT_MARGIN, type OperatingSectorType } from "@/lib/constants/corporations";
import { plantSizeUnits } from "@/lib/constants/facilityQuantum";
import {
  allowedOpeningPlantMultipliers,
  estimateOpeningEarningsBookValueAnchor,
  nppOpeningSlotProfile2027,
  nppOpeningStrategy2027,
  OPENING_ANCHOR_TOP_SHARE_2027,
  selectOpeningAnchorState2027,
} from "./nppOpeningProfile";

function openingMarketCapAnchor(
  countryId: Parameters<typeof nppOpeningSlotProfile2027>[0],
  slotIndex: number,
  lane: OperatingSectorType
): number {
  const profile = nppOpeningSlotProfile2027(countryId, slotIndex);
  const perSectorDailyRevenueAnchor =
    plantSizeUnits(lane) * profile.plantsPerSector * revenuePerCapacityUnit(lane, 1);
  const additional = estimateOpeningEarningsBookValueAnchor({
    countryId,
    type: lane,
    sectorCount: profile.sectorCount,
    perSectorDailyRevenueAnchor,
    profitMargin: DEFAULT_PROFIT_MARGIN,
    startingCapitalAnchor: profile.startingCapitalAnchor,
  });
  return profile.startingCapitalAnchor + additional;
}

describe("nppOpeningSlotProfile2027", () => {
  const representativeLanes: OperatingSectorType[] = [
    "financial",
    "defense",
    "manufacturing",
    "technology",
    "energy",
    "retail",
  ];

  it("places every US slot in the $70M-$150M opening market-cap band", () => {
    for (const lane of representativeLanes) {
      for (let slot = 0; slot < 3; slot++) {
        const cap = openingMarketCapAnchor("US", slot, lane);
        expect(cap, `US slot ${slot} ${lane}`).toBeGreaterThanOrEqual(70_000_000);
        expect(cap, `US slot ${slot} ${lane}`).toBeLessThanOrEqual(150_000_000);
      }
    }
  });

  it("orders country opening tiers US > CN > DE/JP/UK > CA with multi-plant sectors", () => {
    const us = openingMarketCapAnchor("US", 0, "financial");
    const cn = openingMarketCapAnchor("CN", 0, "financial");
    const de = openingMarketCapAnchor("DE", 0, "financial");
    const jp = openingMarketCapAnchor("JP", 0, "financial");
    const uk = openingMarketCapAnchor("UK", 0, "financial");
    const ca = openingMarketCapAnchor("CA", 0, "financial");
    expect(us).toBeGreaterThan(cn);
    expect(cn).toBeGreaterThan(de);
    expect(cn).toBeGreaterThan(jp);
    expect(cn).toBeGreaterThan(uk);
    expect(de).toBeGreaterThan(ca);
    expect(jp).toBeGreaterThan(ca);
    expect(uk).toBeGreaterThan(ca);

    for (const countryId of ["US", "CN", "DE", "JP", "UK", "CA", "BR"] as const) {
      for (let slot = 0; slot < 3; slot++) {
        const profile = nppOpeningSlotProfile2027(countryId, slot);
        expect(profile.plantsPerSector, `${countryId} slot ${slot}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("keeps pre-2027 conformance multipliers at [1] and includes 1 for 2027 NPC banks", () => {
    expect(allowedOpeningPlantMultipliers("1991-default", "US")).toEqual([1]);
    expect(allowedOpeningPlantMultipliers("2019-default", "DE")).toEqual([1]);
    expect(allowedOpeningPlantMultipliers("2027-default", "US")).toEqual([1, 3, 4]);
    expect(allowedOpeningPlantMultipliers("2027-default", "CN")).toEqual([1, 2, 3]);
    expect(allowedOpeningPlantMultipliers("2027-default", "CA")).toEqual([1, 2]);
  });

  it("keeps 2027 opening HQ anchors inside the top GDP tier across all markets", () => {
    const regions = Array.from({ length: 51 }, (_, i) => `R${i}`);
    const maxTierSize = Math.ceil(regions.length * OPENING_ANCHOR_TOP_SHARE_2027);
    const allowed = new Set(regions.slice(0, maxTierSize));

    for (let marketIndex = 0; marketIndex < 15; marketIndex++) {
      for (let slotIndex = 0; slotIndex < 3; slotIndex++) {
        const picked = selectOpeningAnchorState2027(regions, marketIndex, 3, slotIndex);
        expect(picked).not.toBeNull();
        expect(
          allowed.has(picked!),
          `market=${marketIndex} slot=${slotIndex} picked=${picked}`
        ).toBe(true);
      }
    }
    expect(selectOpeningAnchorState2027([], 0, 3, 0)).toBeNull();
  });

  it("assigns balanced 2027 opening recipes for chemical, manufacturing, construction, and energy", () => {
    expect([0, 1, 2].map((i) => nppOpeningStrategy2027("chemical_industries", i))).toEqual([
      "pharmaceuticals",
      "plastics",
      "fertilizers",
    ]);
    expect([0, 1, 2].map((i) => nppOpeningStrategy2027("manufacturing", i))).toEqual([
      "standard",
      "consumer_goods",
      "building_materials",
    ]);
    expect([0, 1, 2].map((i) => nppOpeningStrategy2027("construction", i))).toEqual([
      "infrastructure",
      "standard",
      "infrastructure",
    ]);
    expect([0, 1, 2].map((i) => nppOpeningStrategy2027("energy", i))).toEqual([
      "gas_fired",
      "standard",
      "gas_fired",
    ]);
    expect(nppOpeningStrategy2027("retail", 0)).toBeUndefined();
  });
});
