import { fitOpeningFiscalEnvelope } from "./openingFiscalEnvelope";

/**
 * Largest deficit a 2027 country without a spending law book may open with, as
 * a share of GDP. With nominal growth near 5%, a debt of one year's GDP holds
 * steady at this gap, and no law exists for the player to close a larger one.
 */
export const MAX_OPENING_DEFICIT_GDP_SHARE_2027 = 0.05;

/**
 * Share of the authored corporate tax that simulated companies really pay once a
 * world is running. Every 2027 country measured landed between 14% and 18%.
 */
export const CORPORATE_TAX_DELIVERED_SHARE_2027 = 0.16;

interface CappableBudget {
  gdp: number;
  baselineSpendingByCategory: object;
  baselineStateGrants: number;
}

/**
 * Shrink an authored spending book that its receipts cannot carry, keeping its
 * mix. A book already inside the limit is returned untouched.
 */
export function capOpeningDeficit<T extends CappableBudget>(
  config: T,
  opening: { annualRevenue: number; annualDebtService: number }
): T {
  const byCategory: Record<string, number> = {};
  for (const [category, amount] of Object.entries(config.baselineSpendingByCategory))
    if (typeof amount === "number") byCategory[category] = amount;
  const operating =
    Object.values(byCategory).reduce((sum, amount) => sum + Math.max(0, amount), 0) +
    Math.max(0, config.baselineStateGrants);
  const deficit = operating + opening.annualDebtService - opening.annualRevenue;
  if (!(deficit > config.gdp * MAX_OPENING_DEFICIT_GDP_SHARE_2027)) return config;
  const fitted = fitOpeningFiscalEnvelope({
    gdp: config.gdp,
    annualRevenue: opening.annualRevenue,
    annualDebtService: opening.annualDebtService,
    byCategory,
    stateGrants: config.baselineStateGrants,
    maximumDeficitGdpShare: MAX_OPENING_DEFICIT_GDP_SHARE_2027,
  });
  return {
    ...config,
    baselineSpendingByCategory: fitted.byCategory,
    baselineStateGrants: fitted.stateGrants,
  };
}
