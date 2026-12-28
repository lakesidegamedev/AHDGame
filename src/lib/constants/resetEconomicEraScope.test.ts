import { describe, expect, it } from "vitest";
import { CORPORATION_TYPES, type CorporationType } from "./corporations";
import {
  capacityPricePerUnit,
  computeBuildCost,
  revenuePerCapacityUnitForStrategy,
} from "./capacityEconomy";
import { getStrategy, getEffectiveStrategyRates, getSectorStrategies } from "./sectorStrategies";
import { sectorEntryFeeAnchor } from "@/lib/corporations/foundingPlant";
import { getEraNominalAmount } from "./sectorSeedEra";

// Pre-1991-calibration recipe values (retail and defense standard carry the current shared trims, and stores buy no resale goods). These fixtures
// deliberately do not derive their expectations from the current recipe table.
const LEGACY_INPUTS = {
  manufacturing: {
    energy: 0.18,
    iron: 0.13,
    coal: 0.1,
    electronics: 0.08,
    freight: 0.08,
    real_estate_services: 0.03,
    plastics: 0.07,
  },
  // Updated to reflect the intentional global input-rate trims (54cb7f5c4b, f70419c01e).
  healthcare: {
    pharmaceuticals: 0.037,
    electronics: 0.037,
    software: 0.04,
    energy: 0.017,
    real_estate_services: 0.013,
    food: 0.017,
    vehicles: 0.008,
    plastics: 0.02,
  },
  // Defense standard follows the base recipe table that these presets share.
  defense: {
    steel: 0.105,
    electronics: 0.105,
    iron: 0.053,
    software: 0.053,
    rare_earth: 0.026,
    construction_services: 0.026,
    vehicles: 0.016,
  },
  // Updated to reflect the intentional global input-rate trims (54cb7f5c4b, f70419c01e).
  construction: {
    building_materials: 0.059,
    steel: 0.059,
    energy: 0.054,
    vehicles: 0.036,
    financial_services: 0.023,
    rare_earth: 0.018,
    natural_gas: 0.009,
    timber: 0.032,
    plastics: 0.027,
  },
  retail: {
    energy: 0.041,
    freight: 0.049,
    advertising: 0.065,
    software: 0.041,
    financial_services: 0.033,
    real_estate_services: 0.029,
    plastics: 0.029,
  },
};

describe("1991 reset calibration does not change other era presets", () => {
  it.each([
    [1953, 3],
    [2019, 15],
  ] as const)("preserves %i construction and founding list prices", (year, revenueDays) => {
    for (const sectorType of CORPORATION_TYPES) {
      const rpu = revenuePerCapacityUnitForStrategy(sectorType, "standard", 1);
      expect(capacityPricePerUnit(sectorType, year, 1, "standard")).toBeCloseTo(
        rpu * revenueDays,
        8
      );
      const base = {
        sectorType,
        strategyId: "standard",
        year,
        eraUnitScale: 1,
        units: 10,
        buildPriceScale: 1,
      };
      expect(computeBuildCost({ ...base, founding: true }).totalAnchor).toBeCloseTo(
        10 * rpu * revenueDays * 0.1,
        8
      );
      expect(computeBuildCost(base).totalAnchor).toBeCloseTo(10 * rpu * revenueDays * 0.8, 8);
    }
  });

  it.each(["1953-default", "2019-default"])(
    "preserves %s input recipes, transitions, menus and entry fees",
    (preset) => {
      for (const [type, demand] of Object.entries(LEGACY_INPUTS)) {
        expect(getStrategy(type, "standard", preset).demand).toEqual(demand);
        expect(getEffectiveStrategyRates(type, "standard", null, null, 50, preset).demand).toEqual(
          demand
        );
        expect(
          getSectorStrategies(type, false, preset).find((s) => s.id === "standard")?.demand
        ).toEqual(demand);
      }
      expect(sectorEntryFeeAnchor(preset)).toBe(Math.round(getEraNominalAmount(100_000, preset)));
    }
  );

  it("keeps 1991 recipes and entry fees scoped to the originating preset", () => {
    expect(getStrategy("manufacturing", "standard", "1991-default").demand.energy).toBe(0.112);
    expect(getStrategy("manufacturing", "standard").demand.energy).toBe(0.18);
    expect(sectorEntryFeeAnchor("1991-default")).toBe(2_500);
  });

  it("keeps 1991 construction balanced after the game clock advances and isolates presets", () => {
    const sectorType: CorporationType = "manufacturing";
    const rpu = revenuePerCapacityUnitForStrategy(sectorType, "standard", 1);
    const base = {
      sectorType,
      strategyId: "standard",
      units: 10,
      year: 1992,
      eraUnitScale: 1,
      founding: true,
    };
    expect(computeBuildCost({ ...base, preset: "1991-default" }).totalAnchor).toBeCloseTo(
      10 * rpu,
      8
    );
    expect(
      computeBuildCost({ ...base, year: 1991, preset: "2019-default" }).foundingMultiplier
    ).toBe(0.1);
  });
});
