import { describe, expect, it } from "vitest";
import {
  BASELINE_NEUTRAL_HOUSEHOLD_TAX_RATE,
  computeFundedWageWithholdingClose,
  computeHouseholdTaxWithholding,
  scaleSpendingPowerTopUpForTaxes,
} from "./householdIncidence";
import {
  computePolicyCostPassThroughFactor,
  computeWageCostElasticityMultiplier,
} from "./policyPassThrough";
import { lawFundingEffectiveness, resolveRegionalScopeFactor } from "./lawFunding";
import { capSubsidyCostToGdp, computeConditionedSubsidyModifier } from "./subsidyReform";
import {
  computeInfrastructureLogisticsMultiplier,
  computeRetailAffordabilityTelemetry,
  computeRetailShrinkageRate,
  resolveCompetitionScopePolicy,
} from "./retailPolicyBridge";
import { computePopulationWeightedAverage, computeStateDebtTerms } from "./stateFiscalRules";
import {
  cohortExposureWeight,
  computeAppropriationsLapseSignal,
  computeConsumerShortageGap,
  computeRetailStressApprovalModifier,
  computeShutdownApprovalModifier,
  computeTaxBurdenApprovalModifier,
} from "./politicalAccountability";

describe("householdIncidence rules", () => {
  it("keeps all five remaining cents federal when the state charges no tax", () => {
    const closingCash = new Map([["payer", 0.05]]);
    const result = computeFundedWageWithholdingClose({
      wagesPaidByWalletAnchor: new Map([["payer", 64000]]),
      walletMeta: new Map([["payer", { countryId: "US", stateId: "CA" }]]),
      federalRatesByCountry: new Map([["US", { incomeTaxPct: 60, payrollTaxPct: 10 }]]),
      stateIncomeTaxByState: new Map(),
      collectorOf: () => "collector",
      closingCash,
    });
    expect(result.stateByCountryState).toEqual({});
    expect(result.federalByCountry.US).toBe(0.05);
    expect(result.shortfall).toBeCloseTo(24319.95);
    expect(closingCash.get("payer")).toBe(0);
    expect(closingCash.get("collector")).toBe(0.05);
  });
  it("conserves gross wages = netWages + totalWithheld and caps combined withholding at 65%", () => {
    const res = computeHouseholdTaxWithholding({
      grossWages: 1_000,
      federalIncomeTaxRatePct: 60,
      stateIncomeTaxRatePct: 12,
      payrollTaxRatePct: 15,
    });
    expect(res.netWages + res.totalWithheld).toBeCloseTo(res.grossWages, 9);
    expect(res.effectiveTaxRate).toBeGreaterThan(0.4);
    expect(res.effectiveTaxRate).toBeLessThanOrEqual(0.65);

    const extreme = computeHouseholdTaxWithholding({
      grossWages: 500,
      federalIncomeTaxRatePct: 100,
      stateIncomeTaxRatePct: 50,
      payrollTaxRatePct: 50,
    });
    expect(extreme.effectiveTaxRate).toBeCloseTo(0.65, 9);
    expect(extreme.netWages + extreme.totalWithheld).toBeCloseTo(500, 9);
  });

  it("scales spending-power top-ups baseline-neutrally around 20% effective tax", () => {
    expect(scaleSpendingPowerTopUpForTaxes(100, BASELINE_NEUTRAL_HOUSEHOLD_TAX_RATE)).toBeCloseTo(
      100,
      9
    );
    // Tax cuts below baseline stimulate up to +15%; punitive taxes contract down to 0.45x.
    expect(scaleSpendingPowerTopUpForTaxes(100, 0)).toBeCloseTo(115, 9);
    expect(scaleSpendingPowerTopUpForTaxes(100, 0.4)).toBeCloseTo(75, 9);
    expect(scaleSpendingPowerTopUpForTaxes(100, 0.9)).toBeCloseTo(45, 9);
  });
});

describe("policyPassThrough rules", () => {
  it("stays neutral at baseline tariffs and lifts cost pass-through under tariff/excise walls", () => {
    expect(
      computePolicyCostPassThroughFactor([
        { gdpAnchor: 20_000, tariffRatePct: 5, exciseDutyRatePct: 0, carbonTaxRatePct: 0 },
      ])
    ).toBe(1);
    const highTariff = computePolicyCostPassThroughFactor([
      { gdpAnchor: 20_000, tariffRatePct: 45, exciseDutyRatePct: 10, carbonTaxRatePct: 5 },
    ]);
    expect(highTariff).toBeGreaterThan(1.15);
    expect(highTariff).toBeLessThanOrEqual(1.35);
    const extreme = computePolicyCostPassThroughFactor([
      { gdpAnchor: 20_000, tariffRatePct: 200, exciseDutyRatePct: 100, carbonTaxRatePct: 100 },
    ]);
    expect(extreme).toBe(1.35);
  });

  it("keeps headcount neutral up to 1.15x wage multiplier and trims smoothly above it", () => {
    expect(computeWageCostElasticityMultiplier(1.0)).toBe(1);
    expect(computeWageCostElasticityMultiplier(1.15)).toBe(1);
    const elevated = computeWageCostElasticityMultiplier(1.6);
    expect(elevated).toBeLessThan(1);
    expect(elevated).toBeGreaterThan(0.8);
    expect(computeWageCostElasticityMultiplier(10)).toBe(0.65);
  });
});

describe("lawFunding rules", () => {
  it("maps 0% funding to the 15% statutory floor, 100% to 1.0, and caps overfunding below 1.15", () => {
    expect(lawFundingEffectiveness(0)).toBeCloseTo(0.15, 6);
    expect(lawFundingEffectiveness(0.5)).toBeCloseTo(0.15 + 0.85 * Math.SQRT1_2, 6);
    expect(lawFundingEffectiveness(1)).toBeCloseTo(1, 6);
    expect(lawFundingEffectiveness(2)).toBeGreaterThan(1.1);
    expect(lawFundingEffectiveness(10)).toBeLessThanOrEqual(1.15);
  });

  it("gives exclusively regional laws full 1.0x scope weight only when V2 is active", () => {
    expect(resolveRegionalScopeFactor("regional", false)).toBe(0.5);
    expect(resolveRegionalScopeFactor("regional", true)).toBe(1.0);
    expect(resolveRegionalScopeFactor("both", true)).toBe(0.5);
  });
});

describe("subsidyReform rules", () => {
  it("caps annual subsidies at 4% of GDP and returns exact pro-rata fill ratio", () => {
    const uncapped = capSubsidyCostToGdp({
      rawAnnualCost: 200,
      jurisdictionGdp: 10_000,
    });
    expect(uncapped.capBound).toBe(false);
    expect(uncapped.budgetFillRatio).toBe(1);
    expect(uncapped.cappedAnnualCost).toBe(200);

    const capped = capSubsidyCostToGdp({
      rawAnnualCost: 1_890,
      jurisdictionGdp: 10_000,
    });
    expect(capped.capBound).toBe(true);
    expect(capped.cappedAnnualCost).toBeCloseTo(400, 9);
    expect(capped.budgetFillRatio).toBeCloseTo(400 / 1_890, 9);
  });

  it("denies subsidy margin relief to idle shell sectors and scales smoothly with utilization & fill", () => {
    expect(
      computeConditionedSubsidyModifier({
        baseMarginBonusPp: 15,
        utilizationRatio: 0,
        budgetFillRatio: 1,
      })
    ).toBe(0);
    expect(
      computeConditionedSubsidyModifier({
        baseMarginBonusPp: 15,
        utilizationRatio: 0.9,
        budgetFillRatio: 0.5,
      })
    ).toBeCloseTo(7.5, 9);
  });
});

describe("retailPolicyBridge rules", () => {
  it("tightens conglomerate scope penalties under strict antitrust laws", () => {
    const lax = resolveCompetitionScopePolicy(0, 20);
    const strict = resolveCompetitionScopePolicy(4, 90);
    expect(lax.freeDistinctSectors).toBeGreaterThan(strict.freeDistinctSectors);
    expect(strict.surchargePerSector).toBeGreaterThan(lax.surchargePerSector);
    expect(strict.maxSurcharge).toBeGreaterThan(lax.maxSurcharge);
  });

  it("increases shrinkage in unsafe regions and scales logistics by infrastructure", () => {
    expect(computeRetailShrinkageRate(85)).toBe(0);
    expect(computeRetailShrinkageRate(10)).toBeGreaterThan(0.03);
    expect(computeInfrastructureLogisticsMultiplier(90, 0.9)).toBeGreaterThan(
      computeInfrastructureLogisticsMultiplier(15, 0.1)
    );
  });

  it("aggregates retail shelf sales, taxes, stockouts, and cost-of-living index", () => {
    const telemetry = computeRetailAffordabilityTelemetry({
      sales: [
        {
          storeId: "s1",
          stateId: "CA",
          good: "food",
          units: 50,
          revenue: 600,
          taxCollected: 60,
          wantedUnits: 100,
        },
      ],
      prices: [{ storeId: "s1", good: "food", price: 12, headline: 12, markup: 0.2 }],
      channels: [
        {
          stateId: "CA",
          good: "food",
          budget: 1_000,
          storeSpend: 600,
          taxPaid: 60,
          legacyStoreSpend: 0,
          directSpend: 140,
          frictionKept: 100,
          shortageKept: 100,
          storeUnits: 50,
          legacyStoreUnits: 0,
          directUnits: 14,
        },
      ],
      wholesaleByGood: { food: 10 },
    });
    expect(telemetry.CA.stockoutRate).toBeCloseTo(0.5, 4);
    expect(telemetry.CA.taxCollected).toBeCloseTo(60, 4);
    expect(telemetry.CA.weightedPriceRatio).toBeCloseTo(1.32, 3);
    expect(telemetry.CA.retailCostOfLivingIndex).toBeGreaterThan(120);
  });
});

describe("stateFiscalRules", () => {
  it("prices state debt interest above 5% as debt/GDP climbs and computes borrowing ceiling", () => {
    const low = computeStateDebtTerms({ principal: 50, stateAnnualGdp: 1_000 });
    const high = computeStateDebtTerms({ principal: 450, stateAnnualGdp: 1_000 });
    expect(low.annualInterestRate).toBeCloseTo(0.05, 4);
    expect(high.annualInterestRate).toBeCloseTo(0.12, 4);
    expect(high.borrowingCeiling).toBeCloseTo(450, 4);
  });

  it("computes population-weighted averages instead of unweighted state means", () => {
    const avg = computePopulationWeightedAverage([
      { value: 80, population: 39_000_000 },
      { value: 20, population: 1_000_000 },
    ]);
    expect(avg).toBeCloseTo(78.5, 4);
  });
});

describe("politicalAccountability rules", () => {
  it("penalizes shutdowns, punitive tax wedges, and retail stockouts with differentiated cohort weights", () => {
    expect(cohortExposureWeight("retirees", "pensions")).toBeGreaterThan(
      cohortExposureWeight("owners", "pensions")
    );
    expect(cohortExposureWeight("owners", "corporateTax")).toBeGreaterThan(
      cohortExposureWeight("workers", "corporateTax")
    );
    expect(computeShutdownApprovalModifier({ supplyStatus: "funded" })).toBeNull();
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 4 })?.effect
    ).toBeLessThanOrEqual(-7);
    expect(
      computeTaxBurdenApprovalModifier({ effectiveHouseholdTaxRate: 0.42, salesTaxRatePct: 16 })
        ?.effect
    ).toBeLessThan(-5);
    expect(
      computeRetailStressApprovalModifier({
        stockoutRate: 0.35,
        retailCostOfLivingIndex: 135,
        shortageKeptShare: 0.25,
      })?.effect
    ).toBeLessThan(-5);
    expect(
      computeConsumerShortageGap({
        stockoutRate: 0.3,
        shortageKeptShare: 0.2,
        retailCostOfLivingIndex: 130,
      })
    ).toBeGreaterThanOrEqual(25);
    expect(computeAppropriationsLapseSignal("shutdown")).toBe(1.5);
    expect(computeAppropriationsLapseSignal("funded")).toBe(0);
  });
});
