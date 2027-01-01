/**
 * Pure income statement waterfall rules for the corporation Financials screen.
 * Keeps gross profit, government subsidies, operating expenses, and operating
 * income reconciled to a single arithmetic definition.
 */

export interface IncomeStatementWaterfallInput {
  totalRevenue: number;
  maintenanceCosts: number;
  laborCosts: number;
  growthCosts: number;
  freightCosts?: number;
  storeGoodsCost?: number;
  subsidyReceived?: number;
  rivalPayout?: number;
  marketingCosts: number;
  logisticsCosts: number;
  rdCosts: number;
  regulatoryBurden: number;
  pensionContributionCost: number;
  pensionTopUpCost: number;
  ceoSalaryCost: number;
}

export interface IncomeStatementWaterfall {
  grossRevenue: number;
  directCosts: number;
  grossProfit: number;
  subsidyReceived: number;
  rivalPayout: number;
  operatingExpenses: number;
  operatingIncome: number;
}

/**
 * Derive each subtotal in the operating waterfall so every displayed line
 * reconciles top-to-bottom:
 *   Gross profit      = Gross revenue - Direct costs
 *   Operating income  = Gross profit + Subsidy received + Monopoly charge share - Operating expenses
 */
export function computeIncomeStatementWaterfall(
  f: IncomeStatementWaterfallInput
): IncomeStatementWaterfall {
  const grossRevenue = f.totalRevenue;
  const directCosts =
    f.maintenanceCosts +
    f.laborCosts +
    f.growthCosts +
    (f.freightCosts ?? 0) +
    (f.storeGoodsCost ?? 0);
  const grossProfit = grossRevenue - directCosts;
  const subsidyReceived = f.subsidyReceived ?? 0;
  const rivalPayout = f.rivalPayout ?? 0;
  const operatingExpenses =
    f.marketingCosts +
    f.logisticsCosts +
    f.rdCosts +
    f.regulatoryBurden +
    f.pensionContributionCost +
    f.pensionTopUpCost +
    f.ceoSalaryCost;
  const operatingIncome = grossProfit + subsidyReceived + rivalPayout - operatingExpenses;

  return {
    grossRevenue,
    directCosts,
    grossProfit,
    subsidyReceived,
    rivalPayout,
    operatingExpenses,
    operatingIncome,
  };
}

/** True when a corporation has active or recently settled cash arrears worth surfacing. */
export function hasActiveCashArrears(
  arrears: { paidLastTurn: number; remaining: number } | null | undefined
): boolean {
  if (!arrears) return false;
  return arrears.paidLastTurn > 0 || arrears.remaining > 0;
}
