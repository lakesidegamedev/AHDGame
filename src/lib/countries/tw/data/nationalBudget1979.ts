import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * TW FY1979 budget. Source: countryeconomy.com Taiwan 1979 GDP per capita $1,957 and population 17,306,700; 36 TWD/USD official rate.
 * USD GDP 33869211900.0; population 17306700; local GDP 1219291628400 TWD.
 */
export const TW_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "TW",
  countryId: "TW",
  fiscalYear: 1979,
  population: 17306700,
  gdp: 1219291628400,
  currencyCode: "TWD",
  economicFactors: {
    gdpGrowth: 8,
    wageGrowth: 11,
    inflationRate: 9.5,
    tradeGrowth: 10,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.22,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.3,
    importValue: 0.22,
    taxableSales: 0.42,
  },
  otherRevenue: 60964581420,
  debt: {
    principal: 243858325680,
    interestRate: 0.1,
    ceiling: 449738715393,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "A",
  baselineSpendingByCategory: {
    defense: 121929162840,
    socialSecurity: 36578748852,
    education: 60964581420,
    healthcare: 36578748852,
    infrastructure: 109736246556,
    other: 73157497704,
  },
  baselineStateGrants: 60964581420,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 25,
    foreignCorporateTax: 25,
    payrollTax: 6,
    tariffs: 20,
    salesTax: 5,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
