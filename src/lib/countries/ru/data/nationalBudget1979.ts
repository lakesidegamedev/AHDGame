import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { COUNTRY_POLICY_CONFIGS } from "@/lib/seeds/reference/basePolicies";

// ── USSR FY1979 — Soviet state budget (command economy, rubles) ─────────────
// Revenue and spending near 60% of GDP, funded mainly by
// enterprise profit remittances + the turnover tax; minimal external debt.
export const RU_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "RU",
  countryId: "RU",
  fiscalYear: 1979,
  // Sum of the 14 regions with their own budget here. A 1979 world adds the
  // Byelorussian and Baltic budgets to the Union; Ukraine is a separate country.
  population: 194_100_000,
  // Soviet GDP $901.6B (UN National Accounts, 1979) at the seeded 2.22 rate, less the
  // Ukrainian (11.8%), Byelorussian (2.5%) and Baltic (3.2%) shares, which follow each
  // republic's part of the 1990 total in the same source.
  gdp: 1_651_700_000_000,
  currencyCode: "SUR",
  economicFactors: {
    gdpGrowth: 2.5, // Brezhnev-era stagnation
    wageGrowth: 3.0,
    inflationRate: 1.0, // suppressed/official (shortages, not open inflation)
    tradeGrowth: 3.0,
    lastUpdated: new Date(0),
  },
  // Nominally balanced Soviet budget: profit remittances +
  // turnover tax extract the plan surplus, so revenue ≈ spend (~57% vs ~60%).
  taxBaseRatios: {
    taxableIncome: 0.05, // tiny flat wage tax
    corporateProfits: 0.32, // large state-enterprise surplus base
    wagesAndSalaries: 0.45,
    importValue: 0.1,
    taxableSales: 0.75, // turnover-tax base (gross turnover)
  },
  // Every absolute rouble line keeps its share of GDP, preserving the revenue ≈ spend shape.
  otherRevenue: 192_000_000_000,
  debt: {
    principal: 139_000_000_000, // minimal external debt
    interestRate: 0.02,
    ceiling: 331_000_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: 165_000_000_000, // large military-industrial complex
    education: 82_700_000_000,
    healthcare: 33_800_000_000,
    socialSecurity: 124_000_000_000,
    infrastructure: 248_000_000_000, // "financing the national economy" (largest line)
    other: 109_000_000_000,
  },
  baselineStateGrants: 222_000_000_000, // transfers to the union republics
  policyDefaults: COUNTRY_POLICY_CONFIGS.su.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS.su.optionIndexes,
  taxPolicyIds: {
    incomeTax: "su_individual_income_tax",
    domesticCorporateTax: "su_enterprise_levy",
    payrollTax: "su_social_insurance",
    tariffs: "su_customs_tariff",
    salesTax: "su_turnover_tax",
  },
};
