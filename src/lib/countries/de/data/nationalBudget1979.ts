import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { COUNTRY_POLICY_CONFIGS } from "@/lib/seeds/reference/basePolicies";

// ── West Germany FY1979 — Schmidt / EMS anchor / Sozialstaat peak ───────────
// GDP 737.37B in euro equivalents (Destatis long series, West Germany 1979); DM pillar of new EMS (March 1979); Bundesbank credibility
// kept inflation at 4.1% vs. double-digit neighbours; Sozialstaat ~25% GDP.
// currencyCode EUR = game proxy for Deutsche Mark (display layer handles name).
export const DE_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "DE",
  countryId: "DE",
  fiscalYear: 1979,
  population: 61_400_000,
  gdp: 737_370_000_000,
  currencyCode: "EUR",
  economicFactors: {
    gdpGrowth: 4.2,
    wageGrowth: 6.0,
    inflationRate: 4.1,
    tradeGrowth: 7.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.35,
    corporateProfits: 0.08,
    wagesAndSalaries: 0.48, // Bismarckian social charges dominant
    importValue: 0.22,
    taxableSales: 0.5,
  },
  otherRevenue: 17_600_000_000,
  debt: {
    principal: 188_000_000_000, // ~26% GDP — very low by later standards
    interestRate: 0.08,
    ceiling: 235_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "AAA",
  baselineSpendingByCategory: {
    socialSecurity: 165_000_000_000, // pensions + unemployment + social assistance
    healthcare: 35_300_000_000,
    education: 17_600_000_000, // Bund share; Länder pay most
    defense: 25_300_000_000, // NATO 3% target; Bundeswehr
    infrastructure: 20_600_000_000,
    other: 29_400_000_000,
  },
  baselineStateGrants: 47_000_000_000,
  policyDefaults: COUNTRY_POLICY_CONFIGS.de.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS.de.optionIndexes,
  taxRateOverrides: {
    incomeTax: 42,
    domesticCorporateTax: 15,
    foreignCorporateTax: 15,
    payrollTax: 20,
    tariffs: 0,
    salesTax: 19,
    solidaritySurcharge: 5.5,
  },
  taxPolicyIds: {},
};
