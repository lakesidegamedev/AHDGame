import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/** Iran FY1979 budget in IRR, using 1979 national totals at the revolution. */
export const IR_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "IR",
  countryId: "IR",
  fiscalYear: 1979,
  population: 37_000_000,
  gdp: 6_345_000_000_000,
  currencyCode: "IRR",
  economicFactors: {
    gdpGrowth: -5.0,
    wageGrowth: 12.0,
    inflationRate: 12.0,
    tradeGrowth: 4.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.14,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.22,
    importValue: 0.14,
    taxableSales: 0.34,
  },
  otherRevenue: 380_700_000_000,
  debt: {
    principal: 760_000_000_000,
    interestRate: 0.08,
    ceiling: 1_200_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "B",
  baselineSpendingByCategory: {
    defense: 317_250_000_000,
    socialSecurity: 190_350_000_000,
    education: 190_350_000_000,
    healthcare: 126_900_000_000,
    infrastructure: 507_600_000_000,
    other: 317_250_000_000,
  },
  baselineStateGrants: 190_350_000_000,
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 7,
    tariffs: 15,
    salesTax: 5,
  },
  policyDefaults: {},
  policyOptionOverrides: {},
  taxPolicyIds: {},
};
