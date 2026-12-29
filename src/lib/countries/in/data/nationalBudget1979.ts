import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * IN FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 152995442497.7; population 671155747; local GDP 1243208981482 INR.
 */
export const IN_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "IN",
  countryId: "IN",
  fiscalYear: 1979,
  population: 671155747,
  gdp: 1243208981482,
  currencyCode: "INR",
  economicFactors: {
    gdpGrowth: 5.5,
    wageGrowth: 8,
    inflationRate: 9,
    tradeGrowth: 6,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.14,
    corporateProfits: 0.1,
    wagesAndSalaries: 0.24,
    importValue: 0.14,
    taxableSales: 0.38,
  },
  otherRevenue: 62160449074,
  debt: {
    principal: 248641796296,
    interestRate: 0.06,
    ceiling: 409849114774,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "B",
  baselineSpendingByCategory: {
    defense: 37296269444,
    socialSecurity: 24864179630,
    education: 24864179630,
    healthcare: 24864179630,
    infrastructure: 87024628704,
    other: 62160449074,
  },
  baselineStateGrants: 99456718519,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 30,
    domesticCorporateTax: 45,
    foreignCorporateTax: 45,
    payrollTax: 5,
    tariffs: 40,
    salesTax: 10,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
