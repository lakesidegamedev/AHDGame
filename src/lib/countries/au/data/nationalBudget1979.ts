import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * AU FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD, SP.POP.TOTL and PA.NUS.FCRF, 1979.
 * USD GDP 135553788481.2; population 14514000; local GDP 121271965449 AUD.
 */
export const AU_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "AU",
  countryId: "AU",
  fiscalYear: 1979,
  population: 14514000,
  gdp: 121271965449,
  currencyCode: "AUD",
  economicFactors: {
    gdpGrowth: 4,
    wageGrowth: 8,
    inflationRate: 9,
    tradeGrowth: 5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.3,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.32,
    importValue: 0.16,
    taxableSales: 0.42,
  },
  otherRevenue: 6063598272,
  debt: {
    principal: 24254393090,
    interestRate: 0.09,
    ceiling: 40763685865,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: 6063598272,
    socialSecurity: 14552635854,
    education: 9095397409,
    healthcare: 7276317927,
    infrastructure: 12127196545,
    other: 12127196545,
  },
  baselineStateGrants: 14552635854,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 45,
    domesticCorporateTax: 46,
    foreignCorporateTax: 46,
    payrollTax: 10,
    tariffs: 15,
    salesTax: 10,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
