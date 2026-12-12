import { describe, it, expect } from "vitest";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategyDefinitions";
import type { OperatingSectorType } from "@/lib/constants/corporationsTables";
import {
  CARBON_REVENUE_ASSESSMENT_SHARE,
  listSectorCarbonProfiles,
  sectorCarbonIntensity,
  sectorDefaultCarbonFactor,
} from "./carbonIntensity";

describe("carbonIntensity rules", () => {
  it("exempts all zero-emission energy methods (solar, wind, hydro, nuclear, fission, fusion)", () => {
    const zeroEmissionEnergy = [
      "solar",
      "wind",
      "hydroelectric",
      "nuclear",
      "advanced_fission",
      "fusion",
      "fusion_commercial",
    ];
    for (const methodId of zeroEmissionEnergy) {
      const result = sectorCarbonIntensity("energy", methodId);
      expect(result.factor, `energy/${methodId}`).toBe(0);
      expect(result.baselineFactor, `energy/${methodId} baseline`).toBe(1);
      expect(result.tier).toBe("zero_emission");
    }
  });

  it("orders fossil, gas, storage, and green energy carbon intensities monotonically", () => {
    const fossil = sectorCarbonIntensity("energy", "standard").factor;
    const gas = sectorCarbonIntensity("energy", "gas_fired").factor;
    const smartGrid = sectorCarbonIntensity("energy", "smart_grid").factor;
    const storage = sectorCarbonIntensity("energy", "grid_storage_utility").factor;
    const solar = sectorCarbonIntensity("energy", "solar").factor;

    expect(fossil).toBe(1);
    expect(gas).toBe(0.45);
    expect(fossil).toBeGreaterThan(gas);
    expect(gas).toBeGreaterThan(smartGrid);
    expect(smartGrid).toBeGreaterThan(storage);
    expect(storage).toBeGreaterThan(solar);
    expect(solar).toBe(0);
  });

  it("rewards green methods across industrial, chemical, ag, logistics, construction, and real estate", () => {
    expect(sectorCarbonIntensity("chemical_industries", "direct_air_capture").factor).toBe(0);
    expect(sectorCarbonIntensity("chemical_industries", "plastics").factor).toBe(1);

    expect(sectorCarbonIntensity("extraction", "coal_mining").factor).toBeGreaterThan(
      sectorCarbonIntensity("extraction", "natural_gas_drilling").factor
    );
    expect(sectorCarbonIntensity("extraction", "autonomous_deep_mining").factor).toBeLessThan(
      sectorCarbonIntensity("extraction", "oil_gas").factor
    );

    expect(sectorCarbonIntensity("manufacturing", "heavy_metals").factor).toBe(1);
    expect(sectorCarbonIntensity("manufacturing", "autonomous_factory").factor).toBeLessThan(0.3);

    expect(sectorCarbonIntensity("logistics", "autonomous_freight").factor).toBeLessThan(
      sectorCarbonIntensity("logistics", "freight_only").factor
    );

    expect(sectorCarbonIntensity("agriculture", "sustainable").factor).toBeLessThan(
      sectorCarbonIntensity("agriculture", "industrial").factor
    );

    expect(sectorCarbonIntensity("construction", "printed_mass_timber").factor).toBeLessThan(
      sectorCarbonIntensity("construction", "infrastructure").factor
    );

    expect(sectorCarbonIntensity("real_estate", "green_building").factor).toBe(0);
    expect(sectorCarbonIntensity("defense", "cyber").factor).toBe(0);
  });

  it("exempts clean service sectors while modestly pricing energy-heavy compute/cloud", () => {
    for (const sector of ["financial", "healthcare", "media", "retail"] as const) {
      expect(sectorDefaultCarbonFactor(sector)).toBe(0);
      expect(sectorCarbonIntensity(sector, "standard").factor).toBe(0);
    }
    expect(sectorCarbonIntensity("technology", "software").factor).toBe(0);
    expect(sectorCarbonIntensity("technology", "ai_platforms").factor).toBeGreaterThan(0);
    expect(sectorCarbonIntensity("telecommunications", "cloud").factor).toBeGreaterThan(
      sectorCarbonIntensity("telecommunications", "wireline").factor
    );
  });

  it("assigns valid bounded carbon intensity to every authored strategy across all 15 sectors", () => {
    for (const [sectorType, strategies] of Object.entries(SECTOR_STRATEGIES) as [
      OperatingSectorType,
      (typeof SECTOR_STRATEGIES)[OperatingSectorType],
    ][]) {
      for (const strategy of strategies) {
        const res = sectorCarbonIntensity(sectorType, strategy.id);
        expect(Number.isFinite(res.factor), `${sectorType}/${strategy.id}`).toBe(true);
        expect(res.factor).toBeGreaterThanOrEqual(0);
        expect(res.factor).toBeLessThanOrEqual(1.5);
        expect(res.reason.length).toBeGreaterThan(10);
        expect(res.reason).not.toMatch(/[—–]/);
      }
    }
    expect(CARBON_REVENUE_ASSESSMENT_SHARE).toBe(0.25);
    expect(listSectorCarbonProfiles().length).toBeGreaterThan(60);
  });
});
