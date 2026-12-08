import { describe, expect, it } from "vitest";
import { computeIncomeStatementWaterfall, hasActiveCashArrears } from "./incomeStatementWaterfall";

describe("computeIncomeStatementWaterfall", () => {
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

  it("clamps negative subsidy input to zero", () => {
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

    expect(result.subsidyReceived).toBe(0);
    expect(result.operatingIncome).toBe(15_000);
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
