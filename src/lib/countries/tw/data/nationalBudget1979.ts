import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** Taiwan FY1979 budget in TWD, using 1979 national totals. */
export const TW_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "TW",
  countryId: "TW",
  fiscalYear: 1979,
  population: 17_500_000,
  gdp: 1_220_000_000_000,
  currencyCode: "TWD",
  economicFactors: {
    gdpGrowth: 8.0,
    wageGrowth: 11.0,
    inflationRate: 9.5,
    tradeGrowth: 10.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.22,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.3,
    importValue: 0.22,
    taxableSales: 0.42,
  },
  otherRevenue: 61_000_000_000,
  debt: {
    principal: 244_000_000_000,
    interestRate: 0.1,
    ceiling: 450_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "A",
  baselineSpendingByCategory: {
    defense: 122_000_000_000,
    socialSecurity: 36_600_000_000,
    education: 61_000_000_000,
    healthcare: 36_600_000_000,
    infrastructure: 109_800_000_000,
    other: 73_200_000_000,
  },
  baselineStateGrants: 61_000_000_000,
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
