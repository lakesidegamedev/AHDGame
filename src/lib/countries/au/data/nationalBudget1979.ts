import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** Australia FY1979 Commonwealth budget in AUD, using 1979 national totals. */
export const AU_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "AU",
  countryId: "AU",
  fiscalYear: 1979,
  population: 14_360_000,
  gdp: 119_000_000_000,
  currencyCode: "AUD",
  economicFactors: {
    gdpGrowth: 4.0,
    wageGrowth: 8.0,
    inflationRate: 9.0,
    tradeGrowth: 5.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.3,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.32,
    importValue: 0.16,
    taxableSales: 0.42,
  },
  otherRevenue: 5_950_000_000,
  debt: {
    principal: 23_800_000_000,
    interestRate: 0.09,
    ceiling: 40_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: 5_950_000_000,
    socialSecurity: 14_280_000_000,
    education: 8_925_000_000,
    healthcare: 7_140_000_000,
    infrastructure: 11_900_000_000,
    other: 11_900_000_000,
  },
  baselineStateGrants: 14_280_000_000,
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
