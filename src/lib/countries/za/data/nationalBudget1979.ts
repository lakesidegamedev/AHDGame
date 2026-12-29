import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** South Africa FY1979 budget in ZAR, using 1979 national totals. */
export const ZA_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "ZA",
  countryId: "ZA",
  fiscalYear: 1979,
  population: 26_000_000,
  gdp: 52_920_000_000,
  currencyCode: "ZAR",
  economicFactors: {
    gdpGrowth: 3.0,
    wageGrowth: 12.0,
    inflationRate: 13.0,
    tradeGrowth: 5.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.22,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.3,
    importValue: 0.18,
    taxableSales: 0.38,
  },
  otherRevenue: 2_646_000_000,
  debt: {
    principal: 15_876_000_000,
    interestRate: 0.11,
    ceiling: 25_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "A",
  baselineSpendingByCategory: {
    defense: 3_175_200_000,
    socialSecurity: 2_116_800_000,
    education: 2_910_600_000,
    healthcare: 1_587_600_000,
    infrastructure: 4_762_800_000,
    other: 3_175_200_000,
  },
  baselineStateGrants: 2_646_000_000,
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
