import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { buildCashFlowBridge } from "@/lib/corporations/rules/cashFlowBridge";
import { reconcileLastTurn } from "@/lib/corporations/rules/lastTurnReconciliation";
import { applyFogToBalanceSheet } from "@/lib/corporations/financialFogOfWar";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { computeIncomeStatement, type IncomeStatementInputs } from "./incomeStatement";
vi.mock("@/lib/pensions/employerPensionCosts", () => ({
  employerPensionCostForTurn: vi.fn().mockResolvedValue({
    contributionAnchorPerTurn: 0,
    topUpAnchorPerTurn: 0,
    schemesInDeficit: 0,
  }),
}));
vi.mock("@/lib/corporations/strengthUpkeep", () => ({
  loadStrengthUpkeepStage: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/corporations/rdDevelopmentFunding", () => ({
  loadRdDevelopmentProjects: vi.fn().mockResolvedValue([]),
}));
function input(profits: number[], lossBank: number): IncomeStatementInputs {
  return {
    db: createMockDb(),
    corporation: {
      _id: new ObjectId(),
      countryId: "US",
      type: "agriculture",
      headquartersState: "CT",
      isPrivate: true,
      liquidCapital: 1000,
      liquidCurrencyCode: "USD",
      sharePrice: 1,
      totalShares: 100,
      marketingBudget: 0,
      taxLossCarryforward: { anchor: lossBank, turn: 99, before: lossBank },
    },
    currentTurn: 100,
    totals: {
      totalRevenue: profits.length * 100,
      totalMaintenanceCosts: profits.length * 100 - profits.reduce((a, b) => a + b, 0),
      totalGrowthCosts: 0,
      totalRegulatoryBurden: 0,
      totalLaborCosts: 0,
    },
    wageBillAnchorPerTurnBySectorId: new Map(),
    restatement: { corpCurrency: "USD", corpRate: 1 },
    fxByCurrency: new Map([["USD", 1]]),
    federalBudgets: [{ countryId: "US", taxRates: { domesticCorporateTax: 20 } }],
    stateBudgetsForTax: [],
    sectorDetails: profits.map((profit) => ({
      _id: new ObjectId(),
      profit,
      financialRevenue: 100,
      revenue: 100,
      countryId: "US",
      stateId: "CT",
    })),
    portfolio: {
      outstandingBonds: [],
      heldBondsSummary: [],
      totalBondHoldingsValue: 0,
      dailyCouponIncome: 0,
      totalStockHoldingsValue: 0,
      imfReceivableRows: [],
      imfReceivablesPrincipal: 0,
      dividendIncomeReceivedDaily: 0,
      imfFacilityInterestPaidDaily: 0,
      imfFacilityInterestReceivedDaily: 0,
      totalDebtAnchor: 0,
      dailyInterestAnchor: 0,
    },
    bankingPolicyPromise: Promise.resolve(null),
    gameState: null,
  } as unknown as IncomeStatementInputs;
}
it("applies the turn loss bank to daily profit and every sector tax line consistently", async () => {
  const result = await computeIncomeStatement(input([100], 80));
  expect(result.displayFederalTax).toBe(4);
  expect([...result.perSectorTax.values()][0].federalTaxPaid).toBe(4);
  expect(result.sectorTaxByCountry.US.federal).toBe(4);
});
it("offsets a profitable site with a loss at another site before taxing", async () => {
  const result = await computeIncomeStatement(input([100, -100], 0));
  expect(result.displayFederalTax).toBe(0);
  expect([...result.perSectorTax.values()].every((tax) => tax.federalTaxPaid === 0)).toBe(true);
});

it("reconciles bank and portfolio rows in corporate currency while disclosing bank book equity", async () => {
  const fixture = input([3], 0);
  fixture.corporation.liquidCapital = 1000.49;
  fixture.corporation.shareEscrowBalance = 5000;
  fixture.corporation.sharePrice = 1.2345;
  fixture.corporation.bankCharter = {
    status: "active",
    currency: "GBP",
    cashReserves: 40.2,
    npcDeposits: 10,
    lastBankingIncome: 0.25,
  } as NonNullable<IncomeStatementInputs["corporation"]["bankCharter"]>;
  fixture.restatement.corpRate = 1.25;
  fixture.fxByCurrency.set("USD", 1.25);
  fixture.fxByCurrency.set("GBP", 0.5);
  Object.assign(fixture.portfolio, {
    totalStockHoldingsValue: 0.4,
    totalBondHoldingsValue: 0.4,
    totalFundHoldingsValue: 0.4,
    imfReceivablesPrincipal: 0.4,
    totalDebtAnchor: 1.6,
    debtBreakdownAnchor: { bonds: 0.4, loans: 0.4, arrears: 0.4, imf: 0.4 },
  });

  const { balanceSheet } = await computeIncomeStatement(fixture);
  const { assets, liabilities, equity } = balanceSheet;
  expect(assets.bankEquity).toBe(76);
  expect(assets.bankValuation).toBe(57);
  expect(assets.bankNPV).toBe(200);
  expect(assets.totalOperatingNPV).toBe(assets.totalSectorNPV + assets.bankNPV!);
  expect(assets.totalPortfolioValue).toBe(
    assets.stockHoldingsValue +
      assets.bondHoldingsValue +
      assets.fundHoldingsValue +
      assets.imfFacilityReceivablesValue
  );
  expect(assets.totalAssets).toBe(1299);
  expect(assets.totalAssets).toBe(
    assets.cashOnHand +
      assets.totalOperatingNPV +
      assets.bankValuation! +
      assets.totalPortfolioValue +
      assets.techAssetValue
  );
  expect(liabilities.totalDebt).toBe(2);
  expect(Object.values(liabilities.debtBreakdown!).reduce((sum, value) => sum + value, 0)).toBe(2);
  expect(equity.bookValue).toBe(assets.totalAssets - liabilities.totalDebt);
  expect(equity.marketCapitalization).toBe(123);
  expect(equity.totalEquity).toBeCloseTo(1040.49);

  const estimate = applyFogToBalanceSheet(
    {
      ...balanceSheet,
      assets: {
        ...assets,
        sectorNPVs: assets.sectorNPVs.map((row) => ({ ...row, sectorId: row.sectorId.toString() })),
      },
    },
    1.06
  );
  expect(estimate.assets).not.toHaveProperty("bankEquity");
  expect(estimate.assets).not.toHaveProperty("bankNPV");
  expect(estimate.assets.otherAssetValue).toBe(273);
  expect(estimate.assets.totalAssets).toBe(
    estimate.assets.cashOnHand +
      estimate.assets.totalSectorNPV +
      estimate.assets.totalPortfolioValue +
      estimate.assets.techAssetValue +
      estimate.assets.otherAssetValue!
  );
  expect(estimate.equity.bookValue).toBe(
    estimate.assets.totalAssets - estimate.liabilities.totalDebt
  );
});

it("reconciles construction spending and escrow funding to the sheet's live cash", async () => {
  const fixture = input([], 0);
  fixture.corporation.liquidCapital = 824.4;
  fixture.corporation.shareEscrowBalance = 50;
  const { balanceSheet } = await computeIncomeStatement(fixture);
  const bridge = buildCashFlowBridge(
    reconcileLastTurn(
      {
        turn: 100,
        revenue: 0,
        totalCosts: 0,
        retained: 0,
        dividendPaid: 0,
        tax: 0,
        cashBefore: 1000,
        cashAfter: 825,
        cashNow: fixture.corporation.liquidCapital,
      },
      [
        { type: "corp_capacity_build", amount: -125 },
        { type: "corp_escrow_funding", amount: -50 },
      ]
    )
  );
  expect(bridge.investingTotal).toBe(-125);
  expect(bridge.financingTotal).toBe(-50);
  expect(bridge.openingCash! + bridge.summedFlows).toBe(bridge.closingCash);
  expect(bridge.closingCash + bridge.sinceCloseDelta!).toBe(balanceSheet.assets.cashOnHand);
  expect(balanceSheet.assets.totalAssets).toBe(balanceSheet.assets.cashOnHand);
});

it("subtracts country-owned debt from book value and preserves alternate equity", async () => {
  const fixture = input([], 0);
  fixture.corporation.countryOwnerId = "US";
  fixture.corporation.liquidCapital = 999.4;
  fixture.portfolio.totalDebtAnchor = 50.6;
  fixture.portfolio.debtBreakdownAnchor = { bonds: 25.3, loans: 25.3 };

  const { balanceSheet } = await computeIncomeStatement(fixture);
  expect(balanceSheet.liabilities.debtBreakdown).toEqual({ bonds: 26, loans: 25 });
  expect(balanceSheet.liabilities.totalDebt).toBe(51);
  expect(balanceSheet.equity.bookValue).toBe(948);
  expect(balanceSheet.equity.totalEquity).toBe(999.4);
});

it("taxes bond coupons actually received once the treasury cash ledger is funded", async () => {
  const fixture = input([0], 0);
  const db = fixture.db as unknown as {
    collection: (name: string) => { findOne: { mockResolvedValue: (v: unknown) => void } };
  };
  db.collection("gameConfig").findOne.mockResolvedValue({ treasuryCashLedgerEnabled: true });
  Object.assign(fixture.portfolio, {
    dailyCouponIncome: 200,
    // 7200 USD received per turn; the other 2400 of accrued coupons sit unpaid.
    latestCorpIncomeRow: { settledBondCouponIncome: 7200 },
  });

  const result = await computeIncomeStatement(fixture);
  expect(result.dailyCouponIncomeLocal).toBe(200);
  expect(result.bondCouponFederalTaxLocal).toBe(Math.round(7200 * TURNS_PER_DAY * 0.2));
});

it("taxes accrued bond coupons while the treasury cash ledger is off", async () => {
  const fixture = input([0], 0);
  const db = fixture.db as unknown as {
    collection: (name: string) => { findOne: { mockResolvedValue: (v: unknown) => void } };
  };
  db.collection("gameConfig").findOne.mockResolvedValue({ treasuryCashLedgerEnabled: false });
  Object.assign(fixture.portfolio, {
    dailyCouponIncome: 200,
    latestCorpIncomeRow: { settledBondCouponIncome: 7200 },
  });

  const result = await computeIncomeStatement(fixture);
  expect(result.bondCouponFederalTaxLocal).toBe(40);
});
