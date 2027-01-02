import { describe, expect, it } from "vitest";
import {
  spendingPowerTopUps,
  wageFactor,
} from "@/lib/market/producerMarket/householdSpendingPowerRules";
import {
  buildWorkingHouseholdDemandMultiplierByState,
  resolveHealthcareCoveragePct,
  resolveHealthcareUninsuredPct,
  spendingPowerPlantWageMultiplier,
  WORKING_HOUSEHOLD_DEMAND_MAX,
  WORKING_HOUSEHOLD_DEMAND_MIN,
  workingHouseholdDemandMultiplier,
} from "./minimumWageDemandRules";

describe("spendingPowerPlantWageMultiplier", () => {
  it("matches base wage x tech when no minimum wage binds", () => {
    expect(
      spendingPowerPlantWageMultiplier({
        wageLevel: 1.0,
        techLaborCostMultiplier: 0.9,
        sectorType: "retail",
        countryKaitz: 0.28,
        stateKaitz: 0,
      })
    ).toBeCloseTo(0.9, 9);
  });

  it("includes max(federal, state) statutory floor so spending-power targets rise with minimum wages", () => {
    const baseline = spendingPowerPlantWageMultiplier({
      wageLevel: 1.0,
      techLaborCostMultiplier: 1.0,
      sectorType: "retail",
      countryKaitz: 0.28,
    });
    const federalRaise = spendingPowerPlantWageMultiplier({
      wageLevel: 1.0,
      techLaborCostMultiplier: 1.0,
      sectorType: "retail",
      countryKaitz: 0.58,
    });
    const higherStateRaise = spendingPowerPlantWageMultiplier({
      wageLevel: 1.0,
      techLaborCostMultiplier: 1.0,
      sectorType: "retail",
      countryKaitz: 0.46,
      stateKaitz: 0.65,
    });

    expect(baseline).toBe(1);
    expect(federalRaise).toBeGreaterThan(1.12);
    expect(higherStateRaise).toBeGreaterThan(federalRaise);
  });

  it("prevents 1-for-1 crowding out in spendingPowerTopUps when minimum wage rises", () => {
    const wallets = [{ accountId: "hh:CA", stateId: "CA", countryId: "US" }];
    const stateById = new Map([
      ["CA", { population: 1_000_000, workingAgePopulation: 600_000, medianIncomeLocal: 60_000 }],
    ]);
    const localPerAnchorByCountry = new Map([["US", 1]]);

    const basePlants = new Map([
      [
        "CA",
        [
          {
            stateId: "CA",
            workers: 60_000,
            wageMultiplier: spendingPowerPlantWageMultiplier({
              wageLevel: 1,
              techLaborCostMultiplier: 1,
              sectorType: "retail",
              countryKaitz: 0.28,
            }),
          },
        ],
      ],
    ]);
    const raisedPlants = new Map([
      [
        "CA",
        [
          {
            stateId: "CA",
            workers: 60_000,
            wageMultiplier: spendingPowerPlantWageMultiplier({
              wageLevel: 1,
              techLaborCostMultiplier: 1,
              sectorType: "retail",
              countryKaitz: 0.65,
            }),
          },
        ],
      ],
    ]);

    expect(
      wageFactor({
        plants: raisedPlants.get("CA")!,
        population: 1_000_000,
        workingAgePopulation: 600_000,
      })
    ).toBeGreaterThan(
      wageFactor({
        plants: basePlants.get("CA")!,
        population: 1_000_000,
        workingAgePopulation: 600_000,
      })
    );

    const baseRows = spendingPowerTopUps({
      wallets,
      stateById,
      localPerAnchorByCountry,
      plantsByState: basePlants,
      incomeByWallet: new Map([["hh:CA", 10_000]]),
      turn: 100,
      startTurn: 1,
      rampTurns: 0,
    });
    const raisedRows = spendingPowerTopUps({
      wallets,
      stateById,
      localPerAnchorByCountry,
      plantsByState: raisedPlants,
      incomeByWallet: new Map([["hh:CA", 11_900]]),
      demandMultiplierByState: new Map([
        ["CA", workingHouseholdDemandMultiplier({ effectiveKaitz: 0.65 })],
      ]),
      turn: 100,
      startTurn: 1,
      rampTurns: 0,
    });

    // Total household purchasing power (wage income + top-up) strictly increases instead of staying flat.
    const baseTotal = 10_000 + (baseRows[0]?.amount ?? 0);
    const raisedTotal = 11_900 + (raisedRows[0]?.amount ?? 0);
    expect(raisedTotal).toBeGreaterThan(baseTotal);
  });
});

describe("healthcare coverage resolution", () => {
  it("prefers v2 coverageRate over v1 universalCare and legacy uninsuredRate", () => {
    expect(
      resolveHealthcareCoveragePct({
        resetCoverageRate: 96,
        politicalUniversalCare: 40,
        legacyUninsuredRatePct: 25,
      })
    ).toBe(96);
    expect(
      resolveHealthcareUninsuredPct({
        resetCoverageRate: 96,
        politicalUniversalCare: 40,
        legacyUninsuredRatePct: 25,
      })
    ).toBe(4);
  });

  it("maps v1 political health.universalCare smoothly and falls back to legacy uninsuredRate", () => {
    const highCare = resolveHealthcareCoveragePct({ politicalUniversalCare: 90 })!;
    const lowCare = resolveHealthcareCoveragePct({ politicalUniversalCare: 20 })!;
    expect(highCare).toBeGreaterThan(lowCare);
    expect(resolveHealthcareUninsuredPct({ legacyUninsuredRatePct: 14 })).toBe(14);
    expect(resolveHealthcareCoveragePct({})).toBeUndefined();
  });
});

describe("workingHouseholdDemandMultiplier", () => {
  it("returns exactly 1.0 when all inputs are absent or neutral", () => {
    expect(workingHouseholdDemandMultiplier({})).toBe(1);
    expect(
      workingHouseholdDemandMultiplier({
        effectiveKaitz: 0.28,
        workerDemandBoost: 0,
        housingCostBurdenIndex: 100,
        healthcareCoveragePct: 90,
        violentCrimeRate: 350,
        nonviolentCrimeRate: 2200,
      })
    ).toBe(1);
  });

  it("lifts propensity smoothly with higher minimum wage, workerDemandBoost, affordable housing, and coverage", () => {
    const low = workingHouseholdDemandMultiplier({ effectiveKaitz: 0.46 });
    const mid = workingHouseholdDemandMultiplier({ effectiveKaitz: 0.58 });
    const high = workingHouseholdDemandMultiplier({
      effectiveKaitz: 0.65,
      workerDemandBoost: 0.03,
      housingCostBurdenIndex: 80,
      healthcareCoveragePct: 98,
      violentCrimeRate: 180,
    });
    expect(low).toBeGreaterThan(1);
    expect(mid).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(mid);
    expect(high).toBeLessThanOrEqual(WORKING_HOUSEHOLD_DEMAND_MAX);
  });

  it("dampens local consumer demand under severe crime, high housing burden, and poor health coverage", () => {
    const stressed = workingHouseholdDemandMultiplier({
      housingCostBurdenIndex: 140,
      healthcareCoveragePct: 68,
      violentCrimeRate: 800,
      nonviolentCrimeRate: 4500,
    });
    expect(stressed).toBeLessThan(1);
    expect(stressed).toBeGreaterThanOrEqual(WORKING_HOUSEHOLD_DEMAND_MIN);
  });

  it("clamps cleanly into [0.95, 1.12] at extreme inputs", () => {
    expect(
      workingHouseholdDemandMultiplier({
        effectiveKaitz: 1.0,
        workerDemandBoost: 0.1,
        housingCostBurdenIndex: 20,
        healthcareCoveragePct: 100,
        violentCrimeRate: 0,
        nonviolentCrimeRate: 0,
      })
    ).toBe(WORKING_HOUSEHOLD_DEMAND_MAX);
    expect(
      workingHouseholdDemandMultiplier({
        workerDemandBoost: -0.1,
        housingCostBurdenIndex: 200,
        healthcareCoveragePct: 20,
        violentCrimeRate: 2000,
        nonviolentCrimeRate: 10000,
      })
    ).toBe(WORKING_HOUSEHOLD_DEMAND_MIN);
  });
});

describe("buildWorkingHouseholdDemandMultiplierByState", () => {
  it("combines federal and state minimum wages, law levers, and live regional conditions", () => {
    const result = buildWorkingHouseholdDemandMultiplierByState({
      states: [
        { stateId: "CA", countryId: "US" },
        { stateId: "TX", countryId: "US" },
      ],
      minWageRatioByCountry: new Map([["US", 0.28]]),
      minWageRatioByState: new Map([["CA", 0.65]]),
      lawLeversByCountry: new Map([["US", { workerDemandBoost: 0.02 }]]),
      lawLeversByState: new Map([["CA", { workerDemandBoost: 0.015 }]]),
      resetSignalsByState: new Map([
        ["CA", { housingCostBurden: 90, coverageRate: 97, violentCrimeRate: 250 }],
        ["TX", { housingCostBurden: 125, coverageRate: 78, violentCrimeRate: 620 }],
      ]),
    });

    expect(result.get("CA")!).toBeGreaterThan(1.05);
    expect(result.get("CA")!).toBeGreaterThan(result.get("TX") ?? 1);
  });

  it("honors explicit authoritative min-wage maps without resurrecting stale lawLevers.wageFloor", () => {
    const result = buildWorkingHouseholdDemandMultiplierByState({
      states: [{ stateId: "NY", countryId: "US" }],
      minWageRatioByCountry: new Map(),
      minWageRatioByState: new Map(),
      lawLeversByCountry: new Map([["US", { wageFloor: 0.65 }]]),
      lawLeversByState: new Map([["NY", { wageFloor: 0.65 }]]),
    });
    expect(result.has("NY")).toBe(false);
  });
});
