import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** Saudi Arabia FY1979 budget in SAR, using 1979 oil-boom totals. */
export const SA_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "SA",
  countryId: "SA",
  fiscalYear: 1979,
  population: 8_000_000,
  gdp: 416_250_000_000,
  currencyCode: "SAR",
  economicFactors: {
    gdpGrowth: 8.0,
    wageGrowth: 9.0,
    inflationRate: 8.0,
    tradeGrowth: 10.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.0,
    corporateProfits: 0.35,
    wagesAndSalaries: 0.12,
    importValue: 0.2,
    taxableSales: 0.15,
  },
  otherRevenue: 45_000_000_000,
  debt: { principal: 0, interestRate: 0.05, ceiling: 40_000_000_000, ceilingLastRaisedYear: 1979 },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: 45_787_500_000,
    socialSecurity: 12_487_500_000,
    education: 16_650_000_000,
    healthcare: 12_487_500_000,
    infrastructure: 41_625_000_000,
    other: 35_381_250_000,
  },
  baselineStateGrants: 20_812_500_000,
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
