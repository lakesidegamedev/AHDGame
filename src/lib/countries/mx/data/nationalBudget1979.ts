import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";

/**
 * MX FY1979 budget. Source: World Bank WDI NY.GDP.MKTP.CD and SP.POP.TOTL, 1979; 22.8 old pesos (MXP) per USD.
 * USD GDP 134531900898.9; population 65648865; local GDP 3067327340496 MXN; 1979 Mexican pesos (MXP) per USD; 1 current MXN = 1,000 MXP..
 */
export const MX_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "MX",
  countryId: "MX",
  fiscalYear: 1979,
  population: 65648865,
  gdp: 3067327340496,
  currencyCode: "MXN",
  economicFactors: {
    gdpGrowth: 9,
    wageGrowth: 18,
    inflationRate: 18,
    tradeGrowth: 10,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.18,
    corporateProfits: 0.12,
    wagesAndSalaries: 0.26,
    importValue: 0.14,
    taxableSales: 0.36,
  },
  otherRevenue: 153366367025,
  debt: {
    principal: 920198202149,
    interestRate: 0.14,
    ceiling: 1470293998896,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: 92019820215,
    socialSecurity: 153366367025,
    education: 184039640430,
    healthcare: 122693093620,
    infrastructure: 368079280860,
    other: 245386187240,
  },
  baselineStateGrants: 214712913835,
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
