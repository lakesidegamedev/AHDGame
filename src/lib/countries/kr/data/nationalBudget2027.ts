import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { krRegions2027 } from "./krRegions2027";

/**
 * 2027 Republic of Korea national fiscal book (continuity calibration, KRW).
 * Population and GDP sum directly from `krRegions2027`.
 */
const population = krRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = krRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const KR_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "KR",
  countryId: "KR",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "KRW",
  economicFactors: {
    gdpGrowth: 2.2,
    wageGrowth: 3.1,
    inflationRate: 2.1,
    tradeGrowth: 3.4,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.48,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.46,
    importValue: 0.34,
    taxableSales: 0.48,
  },
  otherRevenue: Math.round(gdp * 0.03),
  debt: {
    principal: Math.round(gdp * 0.54),
    interestRate: 0.034,
    ceiling: Math.round(gdp * 0.85),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.025),
    socialSecurity: Math.round(gdp * 0.095),
    healthcare: Math.round(gdp * 0.048),
    education: Math.round(gdp * 0.042),
    infrastructure: Math.round(gdp * 0.025),
    other: Math.round(gdp * 0.028),
  },
  baselineStateGrants: Math.round(gdp * 0.022),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 18,
    domesticCorporateTax: 21,
    foreignCorporateTax: 21,
    payrollTax: 9,
    tariffs: 3.5,
    salesTax: 10,
  },
  taxPolicyIds: {},
};
