import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { computeRevenueEffects } from "@/lib/corporations/rules/revenueEffects";
import type { CorporationLookups } from "../types";
import {
  accumulateMarginModifiers,
  fundedInlineMargins,
  type MarginStackInput,
} from "./marginStack";

function makeInput(overrides?: {
  sectorType?: MarginStackInput["sector"]["sectorType"];
  lawLeversByCountry?: CorporationLookups["lawLeversByCountry"];
  lawLeversByState?: CorporationLookups["lawLeversByState"];
}): MarginStackInput {
  const corpId = new ObjectId();
  const sectorId = new ObjectId();
  const lookups = {
    revenueEffects: { enabled: true, monopolyCharge: false, dominanceCost: false },
    activeSubsidies: [],
    activeFtaPairs: new Set<string>(),
    activeDisasterEffectsByState: new Map(),
    exportIntensityByCountry: new Map(),
    stateSectorSpecializationByState: new Map(),
    stateResourceCapacityByState: new Map(),
    macroInflationByCountry: new Map(),
    macroDebtToGdpByCountry: new Map(),
    macroDeficitByCountry: new Map(),
    sovereignDefaultMarginByCorpId: new Map(),
    investorConfidenceByCountry: new Map(),
    economicModelByCountry: new Map(),
    regionalConditionMarginByState: new Map(),
    nationalCommodityBalancesByCountry: new Map(),
    rawStateBalances: new Map(),
    stateMetricsByState: new Map(),
    politicalBaseModifiersByState: new Map(),
    lawLeversByCountry: overrides?.lawLeversByCountry,
    lawLeversByState: overrides?.lawLeversByState,
  } as unknown as CorporationLookups;

  return {
    corp: {
      _id: corpId,
      countryId: "US",
      headquartersState: "TX",
      type: overrides?.sectorType ?? "manufacturing",
      secondaryType: undefined,
      typeSwitchTurn: undefined,
      groupRestructuringPenalty: undefined,
      countryOwnerId: undefined,
      logisticsStrength: 0,
      soeMandate: undefined,
    },
    sector: {
      _id: sectorId,
      stateId: "TX",
      sectorType: overrides?.sectorType ?? "manufacturing",
      strategyId: "standard",
      transitionFromStrategyId: undefined,
      transitionStartTurn: undefined,
      countryId: "US",
      profitMargin: 15,
      soeMandate: undefined,
    },
    lookups,
    sectorId: sectorId.toHexString(),
    corpId: corpId.toHexString(),
    tariffMarket: {
      tariffs: [],
      weights: { globalWeight: 1, nationalWeight: 0, localWeight: 0 },
      domesticMalus: 0,
    },
    strategySupply: {},
    strategyDemand: {},
    strategyIsTransitioning: false,
    techEffects: {
      marginBonus: 0,
      tariffShield: 0,
      dominanceShield: 0,
      outputRateMult: {},
      inputRateMult: {},
      laborCostMultiplier: 1,
      growthCostMultiplier: 1,
      expansionDiscount: 0,
    } as unknown as MarginStackInput["techEffects"],
    sectorMarketSharePct: 10,
    nationalDominanceSharePct: 5,
    sectorCountryId: "US",
    corpCountry: "US",
    turn: 50,
    currentTurn: 50,
    plantsEnabled: true,
    isFunded: true,
    skipLegacyMargin: false,
    plantsRampLambda: 1,
    newNegativeProductionTurns: 0,
    newPolicyLevel: 0,
    embargoTradeExposureActive: false,
    soeConcentrationMultiplier: 1,
    corpSectorCount: 1,
    strikeMarginModifier: 0,
    wideCommodityBalances: new Map(),
    politicalBoard: undefined,
    marginLevelTrimPp: 0,
  };
}

describe("marginStack LawLevers wiring", () => {
  it("stays neutral when no federal or state lawLevers are present", () => {
    const funded = fundedInlineMargins(makeInput());
    expect(funded.regulatoryClimateMod).toBe(0);
    expect(funded.energyCostMarginMod).toBe(0);
    expect(funded.revenueEffectLegs.regulatoryClimate).toBeUndefined();
    expect(funded.revenueEffectLegs.energyPolicyCost).toBeUndefined();
  });

  it("wires combined federal + state regulatoryCostPp and energyCostMult into funded revenueEffectLegs and legacy totalMarginMod", () => {
    const neutral = accumulateMarginModifiers(makeInput({ sectorType: "manufacturing" }));
    const proBusiness = accumulateMarginModifiers(
      makeInput({
        sectorType: "manufacturing",
        lawLeversByCountry: new Map([
          [
            "US",
            {
              importFreight: 1,
              exportFreight: 1,
              monopolyCharge: 1,
              readiness: 0,
              wageFloor: 0,
              regulatoryCostPp: 1.2,
              capexBuildCostMult: 1,
              energyCostMult: 0.9,
              unionLawBias: 0,
              workerDemandBoost: 0,
              sovereignSpreadBps: 0,
            },
          ],
        ]),
        lawLeversByState: new Map([
          [
            "TX",
            {
              importFreight: 1,
              exportFreight: 1,
              monopolyCharge: 1,
              readiness: 0,
              wageFloor: 0,
              regulatoryCostPp: 0.8,
              capexBuildCostMult: 1,
              energyCostMult: 0.95,
              unionLawBias: 0,
              workerDemandBoost: 0,
              sovereignSpreadBps: 0,
            },
          ],
        ]),
      })
    );

    expect(proBusiness.regulatoryClimateMod).toBeCloseTo(2.0, 6);
    expect(proBusiness.energyCostMarginMod).toBeGreaterThan(1.5);
    expect(proBusiness.revenueEffectLegs.regulatoryClimate).toBeCloseTo(2.0, 6);
    expect(proBusiness.revenueEffectLegs.energyPolicyCost).toBeCloseTo(
      proBusiness.energyCostMarginMod,
      6
    );
    expect(proBusiness.totalMarginMod - neutral.totalMarginMod).toBeCloseTo(
      proBusiness.regulatoryClimateMod + proBusiness.energyCostMarginMod,
      6
    );

    // Reconciliation: computeRevenueEffects lines sum to totalPp and totalAmount.
    const effects = computeRevenueEffects({
      soldRevenue: 100_000,
      legs: proBusiness.revenueEffectLegs,
    });
    expect(effects.lines.some((l) => l.key === "regulatoryClimate")).toBe(true);
    expect(effects.lines.some((l) => l.key === "energyPolicyCost")).toBe(true);
    expect(effects.lines.reduce((sum, l) => sum + l.amount, 0)).toBeCloseTo(effects.totalAmount, 6);
  });

  it("applies regulatoryCostPp to technology while leaving energyCostMarginMod at 0 for non-energy sectors", () => {
    const tech = fundedInlineMargins(
      makeInput({
        sectorType: "technology",
        lawLeversByCountry: new Map([
          [
            "US",
            {
              importFreight: 1,
              exportFreight: 1,
              monopolyCharge: 1,
              readiness: 0,
              wageFloor: 0,
              regulatoryCostPp: -1.5,
              capexBuildCostMult: 1,
              energyCostMult: 1.12,
              unionLawBias: 0,
              workerDemandBoost: 0,
              sovereignSpreadBps: 0,
            },
          ],
        ]),
      })
    );
    expect(tech.regulatoryClimateMod).toBeCloseTo(-1.5, 6);
    expect(tech.energyCostMarginMod).toBe(0);
    expect(tech.revenueEffectLegs.regulatoryClimate).toBeCloseTo(-1.5, 6);
    expect(tech.revenueEffectLegs.energyPolicyCost).toBeUndefined();
  });
});
