import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * ZA FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 63038658088.9; population 28634162; local GDP 53079974907 ZAR.
 */
export const ZA_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "ZA",
  countryId: "ZA",
  fiscalYear: 1979,
  population: 28634162,
  gdp: 53079974907,
  currencyCode: "ZAR",
  economicFactors: {
    gdpGrowth: 3,
    wageGrowth: 12,
    inflationRate: 13,
    tradeGrowth: 5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.22,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.3,
    importValue: 0.18,
    taxableSales: 0.38,
  },
  otherRevenue: 2653998745,
  debt: {
    principal: 15923992472,
    interestRate: 0.11,
    ceiling: 25075573936,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "A",
  baselineSpendingByCategory: {
    defense: 3184798494,
    socialSecurity: 2123198996,
    education: 2919398620,
    healthcare: 1592399247,
    infrastructure: 4777197742,
    other: 3184798494,
  },
  baselineStateGrants: 2653998745,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 45,
    domesticCorporateTax: 42,
    foreignCorporateTax: 42,
    payrollTax: 5,
    tariffs: 10,
    salesTax: 4,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
