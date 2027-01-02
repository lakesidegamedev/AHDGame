import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { buildCashFlowBridge } from "@/lib/corporations/rules/cashFlowBridge";
import { reconcileLastTurn } from "@/lib/corporations/rules/lastTurnReconciliation";
import { applyFogToBalanceSheet } from "@/lib/corporations/financialFogOfWar";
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

it("projects bond coupon tax on coupons actually received under the treasury cash ledger", async () => {
  const funded = input([0], 0);
  funded.federalBudgets = [
    {
      countryId: "US",
      taxRates: {
        incomeTax: 0,
        domesticCorporateTax: 30,
        foreignCorporateTax: 0,
        payrollTax: 0,
        tariffs: 0,
        salesTax: 0,
      },
    },
  ] as IncomeStatementInputs["federalBudgets"];
  funded.treasuryCashLedgerEnabled = true;
  funded.portfolio.dailyCouponIncome = 24_000;
  funded.portfolio.latestCorpIncomeRow = { settledBondCouponIncome: 500, turn: 99 };
  const projected = await computeIncomeStatement(funded);
  expect(projected.bondCouponFederalTaxLocal).toBe(3_600);
  expect(projected.displayFederalTax).toBe(3_600);
  expect(projected.federalTaxByCountry.US).toBe(3_600);

  const legacy = input([0], 0);
  legacy.federalBudgets = funded.federalBudgets;
  legacy.portfolio.dailyCouponIncome = 24_000;
  legacy.portfolio.latestCorpIncomeRow = { settledBondCouponIncome: 500, turn: 99 };
  const legacyProjected = await computeIncomeStatement(legacy);
  expect(legacyProjected.bondCouponFederalTaxLocal).toBe(7_200);

  // A per-turn coupon tax charge of 500 received at 30% is 150; the
  // projection expresses the same receipts basis in daily display units.
  expect(projected.bondCouponFederalTaxLocal).toBe(Math.round(500 * 0.3 * 24));
});

it("values sites as the share price does and counts plants still being built", async () => {
  const fixture = input([-100], 0);
  const [row] = fixture.sectorDetails;
  fixture.restatement.corpRate = 2;
  fixture.fxByCurrency.set("USD", 2);
  fixture.sectors = [
    {
      _id: row._id,
      sectorType: "manufacturing",
      capacityBookAnchor: 700,
      valuationProfitHistory: [{ turn: 99, profit: -5 }],
      buildQueue: [{ units: 10, costPaidAnchor: 40, startTurn: 98, completesTurn: 130 }],
    },
  ] as unknown as NonNullable<IncomeStatementInputs["sectors"]>;
  const { assets, equity } = (await computeIncomeStatement(fixture)).balanceSheet;
  expect(assets.totalSectorNPV).toBe(1400);
  expect(assets.constructionInProgressValue).toBeGreaterThan(0);
  expect(assets.totalAssets).toBe(
    assets.cashOnHand + assets.totalSectorNPV + assets.constructionInProgressValue
  );
  expect(equity.bookValue).toBe(assets.totalAssets);
});

it("gates corporate universal tax estimates behind universalTaxesEnabled", async () => {
  const buildFixture = (universalTaxesEnabled: boolean) => {
    const f = input([100], 0);
    f.federalBudgets = [
      {
        countryId: "US",
        taxRates: {
          domesticCorporateTax: 20,
          exciseDuty: 10,
          carbonTax: 10,
        },
      },
    ] as IncomeStatementInputs["federalBudgets"];
    f.sectorDetails = [
      {
        _id: new ObjectId(),
        sectorType: "energy",
        profit: 100,
        financialRevenue: 1_000,
        revenue: 1_000,
        countryId: "US",
        stateId: "CT",
      } as IncomeStatementInputs["sectorDetails"][number],
    ];
    f.gameState = { universalTaxesEnabled } as IncomeStatementInputs["gameState"];
    return f;
  };

  const disabled = await computeIncomeStatement(buildFixture(false));
  expect(disabled.universalTaxesLocal.total).toBe(0);
  expect(disabled.displayFederalTax).toBe(20);

  const enabled = await computeIncomeStatement(buildFixture(true));
  expect(enabled.universalTaxesLocal.total).toBeGreaterThan(0);
  expect(enabled.universalTaxesLocal.excise).toBeGreaterThan(0);
  expect(enabled.universalTaxesLocal.carbon).toBeGreaterThan(0);
  expect(enabled.displayFederalTax).toBe(20 + enabled.universalTaxesLocal.total);
});
