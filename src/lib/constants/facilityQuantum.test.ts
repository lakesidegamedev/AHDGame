import { describe, it, expect } from "vitest";
import {
  FACILITY_TARGET_DAILY_REVENUE_ANCHOR,
  facilitiesFromUnits,
  plantSizeForSector,
  plantSizeMongoExpr,
  plantSizeUnits,
  plantsFromUnitsForSector,
} from "./facilityQuantum";
import { SECTOR_STRATEGIES } from "./sectorStrategies";
import {
  MAX_BUILD_UNITS_PER_ORDER,
  revenuePerCapacityUnit,
  revenuePerCapacityUnitForStrategy,
} from "./capacityEconomy";
import { CORPORATION_TYPES } from "./corporations";

describe("plantSizeUnits", () => {
  it("is a positive integer for every sector type", () => {
    for (const type of CORPORATION_TYPES) {
      const size = plantSizeUnits(type);
      expect(Number.isInteger(size)).toBe(true);
      expect(size).toBeGreaterThanOrEqual(1);
    }
  });

  it("keeps each facility's nameplate near the target daily revenue", () => {
    // Authored values are legible roundings of target / RPU. The band is wide
    // enough for the rounding and deliberately floors at 1 for sectors whose
    // single unit already exceeds the target. When this fails, a
    // strategy or base-price change moved the sector's RPU — re-round the
    // authored entry on purpose rather than loosening the band.
    for (const type of CORPORATION_TYPES) {
      const rpu = revenuePerCapacityUnit(type, 1);
      if (!(rpu > 0)) continue;
      const size = plantSizeUnits(type);
      const nameplate = size * rpu;
      if (rpu >= FACILITY_TARGET_DAILY_REVENUE_ANCHOR) {
        // One unit is already a facility or more; the floor is the answer.
        expect(size).toBe(1);
        continue;
      }
      expect(nameplate).toBeGreaterThan(FACILITY_TARGET_DAILY_REVENUE_ANCHOR * 0.6);
      expect(nameplate).toBeLessThan(FACILITY_TARGET_DAILY_REVENUE_ANCHOR * 1.4);
    }
  });
});

describe("facilitiesFromUnits", () => {
  it("floors to whole facilities but never reports 0 for real capacity", () => {
    expect(facilitiesFromUnits("energy", 0)).toBe(0);
    expect(facilitiesFromUnits("energy", -5)).toBe(0);
    expect(facilitiesFromUnits("energy", NaN)).toBe(0);
    expect(facilitiesFromUnits("energy", 10)).toBe(1);
    expect(facilitiesFromUnits("energy", 6250)).toBe(1);
    expect(facilitiesFromUnits("energy", 18749)).toBe(2);
    expect(facilitiesFromUnits("energy", 62500)).toBe(10);
    expect(facilitiesFromUnits("manufacturing", 1251)).toBe(2);
  });
});

describe("plantSizeForSector", () => {
  it("sizes vehicle recipes on manufacturing sectors near the 625K target", () => {
    const assembly = { sectorType: "manufacturing", strategyId: "vehicle_assembly" };
    expect(plantSizeForSector(assembly)).toBe(13);
    expect(plantsFromUnitsForSector(assembly, 108)).toBe(8);
    const heavy = { sectorType: "manufacturing", strategyId: "vehicle_heavy_machinery" };
    expect(plantSizeForSector(heavy)).toBe(14);
    expect(plantSizeForSector({ sectorType: "manufacturing", strategyId: "standard" })).toBe(625);
    expect(plantSizeForSector({ sectorType: "manufacturing" })).toBe(625);
  });

  it("gives every manufacturing recipe that makes only vehicles a vehicle plant size", () => {
    for (const strategy of SECTOR_STRATEGIES.manufacturing) {
      const outputs = Object.keys(strategy.supply);
      if (!(outputs.length === 1 && outputs[0] === "vehicles")) continue;
      expect(
        plantSizeForSector({ sectorType: "manufacturing", strategyId: strategy.id })
      ).toBeLessThan(25);
    }
  });

  it("keeps a vehicle-recipe plant's nameplate near the target daily revenue", () => {
    for (const [strategyId, expectedSize] of [
      ["vehicle_assembly", 13],
      ["vehicle_heavy_machinery", 14],
    ] as const) {
      const rpu = revenuePerCapacityUnitForStrategy("manufacturing", strategyId, 1);
      const size = plantSizeForSector({ sectorType: "manufacturing", strategyId });
      expect(size).toBe(expectedSize);
      expect(size * rpu).toBeGreaterThan(FACILITY_TARGET_DAILY_REVENUE_ANCHOR * 0.6);
      expect(size * rpu).toBeLessThan(FACILITY_TARGET_DAILY_REVENUE_ANCHOR * 1.4);
    }
  });

  it("gives bulk updates a per-document size that matches the per-sector helper", () => {
    expect(plantSizeMongoExpr({ sectorType: "energy" })).toBe(6250);
    expect(plantSizeMongoExpr({ sectorType: "technology" })).toBe(625);
    expect(plantSizeMongoExpr({ sectorType: "manufacturing" })).toEqual({
      $switch: {
        branches: [
          { case: { $eq: ["$strategyId", "vehicle_assembly"] }, then: 13 },
          { case: { $eq: ["$strategyId", "vehicle_heavy_machinery"] }, then: 14 },
        ],
        default: 625,
      },
    });
  });

  it("allows multi-million facility orders across every sector within MAX_BUILD_UNITS_PER_ORDER", () => {
    for (const type of CORPORATION_TYPES) {
      const size = plantSizeUnits(type);
      const maxFacilities = Math.floor(MAX_BUILD_UNITS_PER_ORDER / size);
      expect(maxFacilities).toBeGreaterThanOrEqual(1_000_000_000);
      expect(Number.isSafeInteger(maxFacilities * size)).toBe(true);
    }
  });
});
