import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";
import { COUNTRY_POLICY_CONFIGS } from "@/lib/seeds/reference/basePolicies";

/**
 * 2027 Republic of Turkey central fiscal book (TRY, continuity calibration).
 * Population, GDP, debt ratio, growth, and inflation align with
 * `NATIONAL_FIGURES_2027.TR`. Tax rates reflect modern Turkish law:
 * progressive gelir vergisi (top 40%, effective anchor 35%), kurumlar vergisi
 * (25%), SSK social charges (20%), customs duties (5%), and KDV/VAT (20%).
 */
const { population, gdp, grossDebt, realGrowth, inflation, fiscal } = NATIONAL_FIGURES_2027.TR;
const debtPrincipal = Math.round((gdp * grossDebt) / 100);
const interestRate = 0.21;
const primarySpending = Math.max(
  0,
  (gdp * fiscal.expenditure) / 100 - debtPrincipal * interestRate
);

export const TR_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "TR",
  countryId: "TR",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "TRY",
  economicFactors: {
    gdpGrowth: realGrowth,
    wageGrowth: Number((inflation + realGrowth / 2).toFixed(1)),
    inflationRate: inflation,
    tradeGrowth: 3.4,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.16,
    corporateProfits: 0.05,
    wagesAndSalaries: 0.24,
    importValue: 0.12,
    taxableSales: 0.35,
  },
  // Special consumption tax (OTV), stamp duties, state dividends, and fees.
  otherRevenue: Math.round(gdp * 0.118),
  debt: {
    principal: debtPrincipal,
    interestRate,
    ceiling: Math.round(debtPrincipal * 1.45),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BB",
  baselineSpendingByCategory: {
    socialSecurity: Math.round(primarySpending * 0.22),
    defense: Math.round(primarySpending * 0.15),
    education: Math.round(primarySpending * 0.17),
    healthcare: Math.round(primarySpending * 0.12),
    infrastructure: Math.round(primarySpending * 0.16),
    other: Math.round(primarySpending * 0.11),
  },
  baselineStateGrants: Math.round(primarySpending * 0.07),
  policyDefaults: COUNTRY_POLICY_CONFIGS.tr.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS.tr.optionIndexes,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 25,
    foreignCorporateTax: 25,
    payrollTax: 20,
    tariffs: 5,
    salesTax: 20,
  },
  taxPolicyIds: {
    incomeTax: "tr_income_tax",
    domesticCorporateTax: "tr_corporate_tax",
    payrollTax: "tr_social_charges",
    tariffs: "tr_customs_tariff",
    salesTax: "tr_sales_tax",
  },
};
