import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { COUNTRY_POLICY_CONFIGS } from "@/lib/seeds/reference/basePolicies";

// ── China FY1979 — Deng reform era / Four Modernizations / SEZs ─────────────
// GDP $178.7B (UN National Accounts, 1979) at the seeded 1.55 rate; Deng consolidates power Jan 1979; SEZs authorized July 1979;
// Sino-Vietnamese War Feb 1979; state planning still dominant; rural reform begins.
export const CN_NATIONAL_BUDGET_1979: NationalBudgetSeedConfig = {
  budgetId: "CN",
  countryId: "CN",
  fiscalYear: 1979,
  population: 977_000_000,
  gdp: 277_000_000_000,
  currencyCode: "CNY",
  economicFactors: {
    gdpGrowth: 7.6,
    wageGrowth: 5.0,
    inflationRate: 2.0, // official; shortages differ
    tradeGrowth: 8.0,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.02, // no individual income tax yet (introduced 1981)
    corporateProfits: 0.35, // state enterprise profit remittances dominant
    wagesAndSalaries: 0.38,
    importValue: 0.08,
    taxableSales: 0.42,
  },
  otherRevenue: 9_910_000_000,
  debt: {
    principal: 3_960_000_000,
    interestRate: 0.04,
    ceiling: 14_900_000_000,
    ceilingLastRaisedYear: 1979,
  },
  creditRating: "B",
  baselineSpendingByCategory: {
    defense: 11_400_000_000, // PLA; Sino-Vietnamese War
    education: 4_960_000_000,
    infrastructure: 34_700_000_000, // plan investment; heavy industry
    agriculture: 5_450_000_000, // rural reform incentives
    socialSecurity: 2_480_000_000,
    other: 9_910_000_000,
  },
  baselineStateGrants: 7_430_000_000,
  policyDefaults: COUNTRY_POLICY_CONFIGS.cn.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS.cn.optionIndexes,
  taxRateOverrides: {
    incomeTax: 45,
    domesticCorporateTax: 25,
    foreignCorporateTax: 25,
    payrollTax: 28,
    tariffs: 0,
    salesTax: 13,
    landValueAddedTax: 40,
    urbanMaintenanceTax: 7,
    stampDuty: 0.05,
  },
  taxPolicyIds: {},
};
