import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { arRegions2027 } from "./arRegions2027";

/**
 * 2027 Argentine Republic national fiscal book (continuity calibration, ARS).
 * Population and GDP sum directly from `arRegions2027`.
 */
const population = arRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = arRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const AR_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "AR",
  countryId: "AR",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "ARS",
  economicFactors: {
    gdpGrowth: 3.2,
    wageGrowth: 19.5,
    inflationRate: 18.0,
    tradeGrowth: 4.5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.42,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.4,
    importValue: 0.18,
    taxableSales: 0.48,
  },
  otherRevenue: Math.round(gdp * 0.035),
  debt: {
    principal: Math.round(gdp * 0.78),
    interestRate: 0.115,
    ceiling: Math.round(gdp * 1.15),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "CCC",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.008),
    socialSecurity: Math.round(gdp * 0.095),
    healthcare: Math.round(gdp * 0.032),
    education: Math.round(gdp * 0.034),
    infrastructure: Math.round(gdp * 0.018),
    other: Math.round(gdp * 0.038),
  },
  baselineStateGrants: Math.round(gdp * 0.045),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 18,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 12,
    tariffs: 11,
    salesTax: 21,
  },
  taxPolicyIds: {},
};
