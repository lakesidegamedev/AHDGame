import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** India FY1979 union budget in INR, using 1979 national totals. */
export const IN_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "IN",
  countryId: "IN",
  fiscalYear: 1979,
  population: 680_000_000,
  gdp: 1_820_000_000_000,
  currencyCode: "INR",
  economicFactors: {
    gdpGrowth: 5.5,
    wageGrowth: 8.0,
    inflationRate: 9.0,
    tradeGrowth: 6.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.14,
    corporateProfits: 0.1,
    wagesAndSalaries: 0.24,
    importValue: 0.14,
    taxableSales: 0.38,
  },
  otherRevenue: 91_000_000_000,
  debt: {
    principal: 364_000_000_000,
    interestRate: 0.06,
    ceiling: 600_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "B",
  baselineSpendingByCategory: {
    defense: 54_600_000_000,
    socialSecurity: 36_400_000_000,
    education: 36_400_000_000,
    healthcare: 36_400_000_000,
    infrastructure: 127_400_000_000,
    other: 91_000_000_000,
  },
  baselineStateGrants: 145_600_000_000,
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
