import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import {
  calculateInflationWithBreakdown,
  getInflationTarget,
  getNeutralPrimeRate,
  PEGGED_MONEY_GROWTH_COEFF,
} from "@/lib/budget/inflation";
import { MONEY_ACCOUNTING_VERSION } from "@/lib/moneySupply/rules/calculate";
import { moneyGrowthCoefficient } from "@/lib/monetary/brettonWoods";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";
import { getNationalDocId } from "@/lib/constants/nationalScope";

vi.mock("@/lib/turn/commodityInflationPressure", () => ({
  loadCommodityPressureSnapshots: vi.fn().mockResolvedValue(new Map()),
  commodityPressureForCountry: vi.fn().mockReturnValue(0),
  commodityShortagePressureForCountry: vi.fn().mockReturnValue(0),
}));

vi.mock("@/lib/tariffs/tariffInflationExposure", () => ({
  loadTurnTariffInflationExposure: vi.fn().mockResolvedValue(new Map()),
  countryTurnTariffInflationExposure: vi.fn().mockReturnValue({
    available: false,
    mode: "unavailable",
    tariffRate: 0,
    importShare: 0,
    coveredCommodities: [],
    householdAbsorptionValue: 0,
    householdDeliveredTariffPaid: 0,
    productionInputAbsorptionValue: 0,
    productionInputDeliveredTariffPaid: 0,
  }),
}));

import { loadInflationDiagnostics } from "./inflationDiagnostics";

function makeDb() {
  const budgetFindOne = vi.fn();
  const budgetFind = vi.fn(() => ({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: "federal",
        gdp: 30_000_000_000_000,
        surplus: -900_000_000_000,
        economicFactors: { inflationRate: 3.1, wageGrowth: 4.5 },
      },
    ]),
  }));
  const macroFindOne = vi.fn();
  const macroFind = vi.fn(() => ({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: getNationalDocId("US"),
        economic: {
          unemploymentRate: { value: 4.2 },
          gdpGrowth: { value: 3.0 },
          costOfLiving: { value: 100 },
        },
      },
    ]),
  }));
  const statesDocs = [
    {
      countryId: "US",
      gdp: 30_000_000_000_000,
      outputGap: 2.4,
      outputTrendGrowth: 2.5,
      realOutputStartTurn: 1,
    },
  ];
  const statesFind = vi.fn(() => ({ toArray: vi.fn().mockResolvedValue(statesDocs) }));

  const collections: Record<string, unknown> = {
    centralBanks: {
      find: () => ({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: "US",
            countryId: "US",
            primeRate: 4.0,
            chairInfamy: 40,
            policyInflationPressure: 0.2,
            nationalSavingsBalance: 100_000,
            interestRateHistory: [{ turn: 99, rate: 4.0 }],
            inflationHistory: [{ turn: 99, rate: 3.1 }],
          },
        ]),
      }),
    },
    exchangeRates: {
      find: () => ({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: "US",
            countryId: "US",
            rate: 1,
            baseRate: 1,
            monetaryRegime: "floating",
            rateHistory: [],
          },
        ]),
      }),
    },
    savingsLedger: {
      aggregate: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
    },
    moneySupplySnapshots: {
      aggregate: () => ({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: "USD",
            accountingVersion: MONEY_ACCOUNTING_VERSION,
            annualizedM2GrowthPct: 12.0,
          },
        ]),
      }),
    },
    gameState: {
      findOne: vi
        .fn()
        .mockResolvedValue({ currentTurn: 100, currentYear: 2025, startingYear: 2019 }),
    },
    gameConfig: {
      findOne: vi.fn().mockResolvedValue({ moneySupplyEnabled: true }),
    },
    federalBudget: { find: budgetFind, findOne: budgetFindOne },
    macroMetrics: { find: macroFind, findOne: macroFindOne },
    states: { find: statesFind },
  };

  return {
    db: { collection: (name: string) => collections[name] } as unknown as Db,
    spies: { budgetFind, budgetFindOne, macroFind, macroFindOne, statesFind },
    statesDocs,
  };
}

describe("loadInflationDiagnostics", () => {
  it("matches turn calculation inputs including M2 growth, float regime, scrutiny, and output gap without N+1 queries", async () => {
    const { db, spies, statesDocs } = makeDb();
    const payload = await loadInflationDiagnostics(db, 100);
    const us = payload.rows.find((row) => row.countryId === "US");
    expect(us).toBeDefined();

    const coeff = moneyGrowthCoefficient("floating", PEGGED_MONEY_GROWTH_COEFF);
    const measuredGap = nationalOutputGap(statesDocs, 100);
    expect(measuredGap).not.toBeNull();

    const expected = calculateInflationWithBreakdown({
      targetInflation: getInflationTarget("US", 2025),
      neutralPrimeRate: getNeutralPrimeRate("US", 2025),
      unemployment: 4.2,
      gdpGrowth: 3.0,
      primeRate: 4.0,
      primeRateHistory: [4.0],
      surplusToGdp: -900_000_000_000 / 30_000_000_000_000,
      tariffRate: 0,
      wageGrowth: 4.5,
      commodityPressure: 0,
      forexPressure: 0,
      savingsPressure: 0,
      policyStancePressure: 0.2,
      moneySupplyGrowthPct: 12.0,
      moneyGrowthCoeff: coeff,
      centralBankScrutiny: 40,
      housingCostPressure: 0,
      previousInflation: 3.1,
      outputGap: measuredGap!.gap,
      outputGapWeight: measuredGap!.weight,
    });

    expect(us!.computedRate).toBeCloseTo(expected.rate, 6);
    expect(us!.breakdown.moneySupply ?? 0).toBeCloseTo(expected.breakdown.moneySupply ?? 0, 6);
    expect(us!.inputs.moneySupplyGrowthPct).toBe(12.0);
    expect(us!.inputs.moneyGrowthCoeff).toBe(coeff);
    expect(us!.inputs.centralBankScrutiny).toBe(40);
    expect(us!.inputs.outputGap).toBeCloseTo(measuredGap!.gap, 6);

    // Batched reads only: never per-country findOne inside the country loop.
    expect(spies.budgetFind).toHaveBeenCalledTimes(1);
    expect(spies.budgetFindOne).not.toHaveBeenCalled();
    expect(spies.macroFind).toHaveBeenCalledTimes(1);
    expect(spies.macroFindOne).not.toHaveBeenCalled();
    expect(spies.statesFind).toHaveBeenCalledTimes(1);
  });
});
