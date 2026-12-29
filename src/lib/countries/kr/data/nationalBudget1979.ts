import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * KR FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 68083884297.5; population 37534236; local GDP 32952600000000 KRW.
 */
export const KR_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "KR",
  countryId: "KR",
  fiscalYear: 1979,
  population: 37534236,
  gdp: 32952600000000,
  currencyCode: "KRW",
  economicFactors: {
    gdpGrowth: 7,
    wageGrowth: 20,
    inflationRate: 18.3,
    tradeGrowth: 12,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.2,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.28,
    importValue: 0.2,
    taxableSales: 0.4,
  },
  otherRevenue: 1647630000000,
  debt: {
    principal: 7908624000000,
    interestRate: 0.15,
    ceiling: 13210305908474,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: 2143951354755,
    socialSecurity: 988578000000,
    education: 1318104000000,
    healthcare: 659052000000,
    infrastructure: 2636208000000,
    other: 1977156000000,
  },
  baselineStateGrants: 1647630000000,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 40,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 8,
    tariffs: 15,
    salesTax: 10,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
