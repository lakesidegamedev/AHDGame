import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** South Korea FY1979 budget in KRW, using 1979 national totals. */
export const KR_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "KR",
  countryId: "KR",
  fiscalYear: 1979,
  population: 37_500_000,
  gdp: 32_428_000_000_000,
  currencyCode: "KRW",
  economicFactors: {
    gdpGrowth: 7.0,
    wageGrowth: 20.0,
    inflationRate: 18.3,
    tradeGrowth: 12.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.2,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.28,
    importValue: 0.2,
    taxableSales: 0.4,
  },
  otherRevenue: 1_621_400_000_000,
  debt: {
    principal: 7_782_720_000_000,
    interestRate: 0.15,
    ceiling: 13_000_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: 2_109_820_000_000,
    socialSecurity: 972_840_000_000,
    education: 1_297_120_000_000,
    healthcare: 648_560_000_000,
    infrastructure: 2_594_240_000_000,
    other: 1_945_680_000_000,
  },
  baselineStateGrants: 1_621_400_000_000,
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
