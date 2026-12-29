import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * IR FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 90391877325.9; population 38424952; local GDP 6371907016452 IRR.
 */
export const IR_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "IR",
  countryId: "IR",
  fiscalYear: 1979,
  population: 38424952,
  gdp: 6371907016452,
  currencyCode: "IRR",
  economicFactors: {
    gdpGrowth: -5,
    wageGrowth: 12,
    inflationRate: 12,
    tradeGrowth: 4,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.14,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.22,
    importValue: 0.14,
    taxableSales: 0.34,
  },
  otherRevenue: 382314420987,
  debt: {
    principal: 763222905044,
    interestRate: 0.08,
    ceiling: 1205088797438,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "B",
  baselineSpendingByCategory: {
    defense: 318595350823,
    socialSecurity: 191157210494,
    education: 191157210494,
    healthcare: 127438140329,
    infrastructure: 509752561316,
    other: 318595350823,
  },
  baselineStateGrants: 191157210494,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 7,
    tariffs: 15,
    salesTax: 5,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
