import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * SA FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 111858444786.2; population 5703698; local GDP 375937962602 SAR.
 */
export const SA_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "SA",
  countryId: "SA",
  fiscalYear: 1979,
  population: 5703698,
  gdp: 375937962602,
  currencyCode: "SAR",
  economicFactors: {
    gdpGrowth: 8,
    wageGrowth: 9,
    inflationRate: 8,
    tradeGrowth: 10,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0,
    corporateProfits: 0.35,
    wagesAndSalaries: 0.12,
    importValue: 0.2,
    taxableSales: 0.15,
  },
  otherRevenue: 40641941903,
  debt: {
    principal: 0,
    interestRate: 0.05,
    ceiling: 36126170580,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: 41353175886,
    socialSecurity: 11278138878,
    education: 15037518504,
    healthcare: 11278138878,
    infrastructure: 37593796260,
    other: 31954726821,
  },
  baselineStateGrants: 18796898130,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 0,
    domesticCorporateTax: 45,
    foreignCorporateTax: 45,
    payrollTax: 0,
    tariffs: 5,
    salesTax: 0,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
