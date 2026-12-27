import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { mxRegions2027 } from "./mxRegions2027";

/**
 * 2027 United Mexican States national fiscal book (continuity calibration, MXN).
 * Population and GDP sum directly from `mxRegions2027`.
 */
const population = mxRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = mxRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const MX_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "MX",
  countryId: "MX",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "MXN",
  economicFactors: {
    gdpGrowth: 2.1,
    wageGrowth: 4.5,
    inflationRate: 3.5,
    tradeGrowth: 3.4,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.42,
    corporateProfits: 0.16,
    wagesAndSalaries: 0.38,
    importValue: 0.36,
    taxableSales: 0.48,
  },
  otherRevenue: Math.round(gdp * 0.045),
  debt: {
    principal: Math.round(gdp * 0.51),
    interestRate: 0.082,
    ceiling: Math.round(gdp * 0.75),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.008),
    publicSafety: Math.round(gdp * 0.012),
    socialSecurity: Math.round(gdp * 0.064),
    healthcare: Math.round(gdp * 0.03),
    education: Math.round(gdp * 0.036),
    infrastructure: Math.round(gdp * 0.016),
    energyEnterprises: Math.round(gdp * 0.014),
    regionalDevelopment: Math.round(gdp * 0.01),
    agriculture: Math.round(gdp * 0.005),
    environment: Math.round(gdp * 0.004),
    generalAdministration: Math.round(gdp * 0.008),
    other: Math.round(gdp * 0.005),
  },
  baselineStateGrants: Math.round(gdp * 0.035),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 18,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 12,
    tariffs: 6,
    salesTax: 16,
  },
  taxPolicyIds: {},
};
