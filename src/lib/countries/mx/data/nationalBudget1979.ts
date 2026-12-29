import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** Mexico FY1979 budget in MXN, using 1979 oil-boom totals. */
export const MX_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "MX",
  countryId: "MX",
  fiscalYear: 1979,
  population: 69_000_000,
  gdp: 4_172_400_000_000,
  currencyCode: "MXN",
  economicFactors: {
    gdpGrowth: 9.0,
    wageGrowth: 18.0,
    inflationRate: 18.0,
    tradeGrowth: 10.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.18,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.26,
    importValue: 0.14,
    taxableSales: 0.36,
  },
  otherRevenue: 208_620_000_000,
  debt: {
    principal: 1_251_720_000_000,
    interestRate: 0.14,
    ceiling: 2_000_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: 125_172_000_000,
    socialSecurity: 208_620_000_000,
    education: 250_344_000_000,
    healthcare: 166_896_000_000,
    infrastructure: 500_688_000_000,
    other: 333_792_000_000,
  },
  baselineStateGrants: 292_068_000_000,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 42,
    foreignCorporateTax: 42,
    payrollTax: 8,
    tariffs: 15,
    salesTax: 4,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
