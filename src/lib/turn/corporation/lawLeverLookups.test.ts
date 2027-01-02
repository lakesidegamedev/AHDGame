import { describe, expect, it } from "vitest";
import {
  buildCorporationLawLeverLookups,
  buildLawLeversByCountry,
  buildLawLeversByState,
  buildStateMinWageRatioByState,
  buildStateUnionLawBiasByState,
  CAPEX_BUILD_COST_MULT_MAX,
  CAPEX_BUILD_COST_MULT_MIN,
  ENERGY_COST_MARGIN_PP_MAX,
  ENERGY_SENSITIVE_SECTOR_WEIGHTS,
  REGULATORY_COST_PP_MAX,
  REGULATORY_COST_PP_MIN,
  resolveCapexBuildCostMult,
  resolveEnergyCostMarginPp,
  resolveRegulatoryCostPp,
  resolveWorkerDemandBoost,
} from "./lawLeverLookups";

describe("lawLeverLookups", () => {
  it("normalizes federal and state lawLevers and ignores empty entries", () => {
    const byCountry = buildLawLeversByCountry([
      { countryId: "US", lawLevers: { regulatoryCostPp: 1.2 } },
      { countryId: "DE" },
    ]);
    expect(byCountry.size).toBe(1);
    expect(byCountry.get("US")!.regulatoryCostPp).toBe(1.2);
    expect(byCountry.get("US")!.capexBuildCostMult).toBe(1);

    const byState = buildLawLeversByState([
      { _id: "CA", stateId: "CA", lawLevers: { wageFloor: 0.65, capexBuildCostMult: 0.9 } },
      { _id: "WY" },
    ]);
    expect(byState.size).toBe(1);
    expect(byState.get("CA")!.wageFloor).toBe(0.65);
    expect(byState.get("CA")!.capexBuildCostMult).toBe(0.9);
  });

  it("resolves per-state minimum wage floors with explicit override precedence including 0", () => {
    const map = buildStateMinWageRatioByState([
      { stateId: "CA", lawLevers: { wageFloor: 0.65 } },
      { stateId: "NY", lawLevers: { wageFloor: 0.58 }, minimumWageKaitzRatio: 0 },
      { stateId: "WA", minimumWageKaitzRatio: 0.7 },
    ]);
    expect(map.get("CA")).toBe(0.65);
    expect(map.has("NY")).toBe(false);
    expect(map.get("WA")).toBe(0.7);
  });

  it("combines direct state unionLawBias and state L58 lever within [-50, 50]", () => {
    const map = buildStateUnionLawBiasByState([
      { stateId: "MI", unionLawBias: 20, lawLevers: { unionLawBias: 18 } },
      { stateId: "TX", unionLawBias: -30, lawLevers: { unionLawBias: -35 } },
      { stateId: "OH", unionLawBias: 0 },
    ]);
    expect(map.get("MI")).toBe(38);
    expect(map.get("TX")).toBe(-50);
    expect(map.has("OH")).toBe(false);
  });

  it("combines federal + state regulatoryCostPp clamped to [-2.5, +2.5]", () => {
    expect(resolveRegulatoryCostPp(undefined, undefined)).toBe(0);
    expect(
      resolveRegulatoryCostPp({ regulatoryCostPp: 1.2 }, { regulatoryCostPp: 0.8 })
    ).toBeCloseTo(2.0, 9);
    expect(resolveRegulatoryCostPp({ regulatoryCostPp: 2.0 }, { regulatoryCostPp: 1.5 })).toBe(
      REGULATORY_COST_PP_MAX
    );
    expect(resolveRegulatoryCostPp({ regulatoryCostPp: -2.0 }, { regulatoryCostPp: -1.5 })).toBe(
      REGULATORY_COST_PP_MIN
    );
  });

  it("applies energyCostMult smoothly to energy-sensitive sectors and leaves non-energy sectors at 0", () => {
    for (const sector of Object.keys(ENERGY_SENSITIVE_SECTOR_WEIGHTS)) {
      const cheaper = resolveEnergyCostMarginPp(
        sector,
        { energyCostMult: 0.9 },
        { energyCostMult: 0.95 }
      );
      const pricier = resolveEnergyCostMarginPp(
        sector,
        { energyCostMult: 1.1 },
        { energyCostMult: 1.05 }
      );
      expect(cheaper, sector).toBeGreaterThan(0);
      expect(cheaper, sector).toBeLessThanOrEqual(ENERGY_COST_MARGIN_PP_MAX);
      expect(pricier, sector).toBeLessThan(0);
      expect(pricier, sector).toBeGreaterThanOrEqual(-ENERGY_COST_MARGIN_PP_MAX);
    }
    expect(resolveEnergyCostMarginPp("technology", { energyCostMult: 0.88 })).toBe(0);
    expect(resolveEnergyCostMarginPp("financial", { energyCostMult: 1.15 })).toBe(0);
    expect(resolveEnergyCostMarginPp("manufacturing", { energyCostMult: 1.0 })).toBe(0);
  });

  it("multiplies federal x state capexBuildCostMult cleanly within [0.80, 1.22]", () => {
    expect(resolveCapexBuildCostMult(undefined, undefined)).toBe(1);
    expect(
      resolveCapexBuildCostMult({ capexBuildCostMult: 0.9 }, { capexBuildCostMult: 0.92 })
    ).toBeCloseTo(0.828, 9);
    expect(
      resolveCapexBuildCostMult({ capexBuildCostMult: 0.82 }, { capexBuildCostMult: 0.85 })
    ).toBe(CAPEX_BUILD_COST_MULT_MIN);
    expect(
      resolveCapexBuildCostMult({ capexBuildCostMult: 1.18 }, { capexBuildCostMult: 1.15 })
    ).toBe(CAPEX_BUILD_COST_MULT_MAX);
  });

  it("combines federal + state workerDemandBoost and exposes all maps from buildCorporationLawLeverLookups", () => {
    expect(resolveWorkerDemandBoost(undefined, undefined)).toBe(0);
    expect(
      resolveWorkerDemandBoost({ workerDemandBoost: 0.03 }, { workerDemandBoost: 0.02 })
    ).toBeCloseTo(0.042, 9);

    const lookups = buildCorporationLawLeverLookups(
      [{ countryId: "US", lawLevers: { regulatoryCostPp: 1.1, energyCostMult: 0.92 } }],
      [{ stateId: "TX", lawLevers: { wageFloor: 0.52, unionLawBias: -18 } }]
    );
    expect(lookups.lawLeversByCountry?.get("US")?.regulatoryCostPp).toBe(1.1);
    expect(lookups.lawLeversByState?.get("TX")?.unionLawBias).toBe(-18);
    expect(lookups.minWageRatioByState?.get("TX")).toBe(0.52);
    expect(lookups.unionLawBiasByState?.get("TX")).toBe(-18);
  });
});
