import { describe, expect, it } from "vitest";
import { computeIncomeStatementWaterfall, hasActiveCashArrears } from "./incomeStatementWaterfall";

describe("computeIncomeStatementWaterfall", () => {
  it("adds the monopoly charge share on its own line, so the rows reach operating income", () => {
    const base = {
      totalRevenue: 1000,
      maintenanceCosts: 600,
      laborCosts: 0,
      growthCosts: 0,
      marketingCosts: 50,
      logisticsCosts: 0,
      rdCosts: 0,
      regulatoryBurden: 0,
      pensionContributionCost: 0,
      pensionTopUpCost: 0,
      ceoSalaryCost: 0,
    };
    const without = computeIncomeStatementWaterfall(base);
    const paid = computeIncomeStatementWaterfall({ ...base, rivalPayout: 70 });
    expect(paid.grossProfit).toBe(without.grossProfit);
    expect(paid.rivalPayout).toBe(70);
    expect(paid.operatingIncome).toBe(without.operatingIncome + 70);
  });

  it("reconciles gross profit + subsidy received - operating expenses = operating income", () => {
    const result = computeIncomeStatementWaterfall({
      totalRevenue: 368_000_000,
      maintenanceCosts: 206_000_000,
      laborCosts: 18_500_000,
      storeGoodsCost: 4_100_000,
      freightCosts: 41_200,
      growthCosts: 0,
      subsidyReceived: 33_800_000,
      marketingCosts: 1_000_000,
      logisticsCosts: 500_000,
      rdCosts: 1_000_000,
      regulatoryBurden: 0,
      pensionContributionCost: 0,
      pensionTopUpCost: 0,
      ceoSalaryCost: 0,
    });

    expect(result.directCosts).toBe(228_641_200);
    expect(result.grossProfit).toBe(139_358_800);
    expect(result.subsidyReceived).toBe(33_800_000);
    expect(result.operatingExpenses).toBe(2_500_000);
    expect(result.operatingIncome).toBe(170_658_800);
    expect(result.grossProfit + result.subsidyReceived - result.operatingExpenses).toBe(
      result.operatingIncome
    );
  });

  it("preserves negative maintenance credits without double-counting wages", () => {
    const result = computeIncomeStatementWaterfall({
      totalRevenue: 100_000,
      maintenanceCosts: -5_000,
      laborCosts: 40_000,
      growthCosts: 2_000,
      freightCosts: 3_000,
      storeGoodsCost: 0,
      subsidyReceived: 10_000,
      marketingCosts: 5_000,
      logisticsCosts: 2_000,
      rdCosts: 3_000,
      regulatoryBurden: 1_000,
      pensionContributionCost: 500,
      pensionTopUpCost: 250,
      ceoSalaryCost: 250,
    });

    expect(result.directCosts).toBe(40_000);
    expect(result.grossProfit).toBe(60_000);
    expect(result.operatingExpenses).toBe(12_000);
    expect(result.operatingIncome).toBe(58_000);
  });

  it("preserves a negative subsidy clawback so operating income still ties to the engine", () => {
    const result = computeIncomeStatementWaterfall({
      totalRevenue: 50_000,
      maintenanceCosts: 20_000,
      laborCosts: 10_000,
      growthCosts: 0,
      subsidyReceived: -500,
      marketingCosts: 5_000,
      logisticsCosts: 0,
      rdCosts: 0,
      regulatoryBurden: 0,
      pensionContributionCost: 0,
      pensionTopUpCost: 0,
      ceoSalaryCost: 0,
    });

    expect(result.subsidyReceived).toBe(-500);
    expect(result.grossProfit).toBe(20_000);
    expect(result.operatingIncome).toBe(14_500);
  });

  it("matches the backend operatingIncome definition for buildFinancials output", () => {
    // Mirrors incomeStatement.ts:258 and financials.ts:110 where maintenance is net of labour.
    const totalRevenue = 368_420_000;
    const totalMaintenanceCosts = 224_500_000;
    const totalLaborCosts = 18_500_000;
    const totalStoreGoodsCost = 4_100_000;
    const totalFreightCosts = 41_200;
    const totalGrowthCosts = 120_000;
    const totalRegulatoryBurden = 85_000;
    const totalSubsidyReceived = 33_800_000;
    const marketingBudget = 1_000_000;
    const logisticsBudget = 500_000;
    const rdBudget = 1_000_000;
    const ceoSalary = 250_000;
    const pensionContributionCost = 300_000;
    const pensionTopUpCost = 50_000;

    const backendOperatingCosts =
      totalMaintenanceCosts +
      totalGrowthCosts +
      totalRegulatoryBurden +
      totalFreightCosts +
      totalStoreGoodsCost +
      marketingBudget +
      logisticsBudget +
      rdBudget +
      ceoSalary +
      pensionContributionCost +
      pensionTopUpCost;
    const backendOperatingIncome = totalRevenue + totalSubsidyReceived - backendOperatingCosts;

    const result = computeIncomeStatementWaterfall({
      totalRevenue,
      maintenanceCosts: totalMaintenanceCosts - totalLaborCosts,
      laborCosts: totalLaborCosts,
      storeGoodsCost: totalStoreGoodsCost,
      freightCosts: totalFreightCosts,
      growthCosts: totalGrowthCosts,
      subsidyReceived: totalSubsidyReceived,
      marketingCosts: marketingBudget,
      logisticsCosts: logisticsBudget,
      rdCosts: rdBudget,
      regulatoryBurden: totalRegulatoryBurden,
      pensionContributionCost,
      pensionTopUpCost,
      ceoSalaryCost: ceoSalary,
    });

    expect(result.operatingIncome).toBe(backendOperatingIncome);
  });
});

describe("hasActiveCashArrears", () => {
  it("returns false for null, undefined, or zero balances", () => {
    expect(hasActiveCashArrears(null)).toBe(false);
    expect(hasActiveCashArrears(undefined)).toBe(false);
    expect(hasActiveCashArrears({ paidLastTurn: 0, remaining: 0 })).toBe(false);
  });

  it("returns true when either paidLastTurn or remaining is positive", () => {
    expect(hasActiveCashArrears({ paidLastTurn: 100, remaining: 0 })).toBe(true);
    expect(hasActiveCashArrears({ paidLastTurn: 0, remaining: 250 })).toBe(true);
    expect(hasActiveCashArrears({ paidLastTurn: 100, remaining: 250 })).toBe(true);
  });
});
