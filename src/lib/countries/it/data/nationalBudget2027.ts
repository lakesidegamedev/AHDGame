import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { NATIONAL_FIGURES_2027 } from "@/lib/seeds/reference/nationalFigures2027";
import { COUNTRY_POLICY_CONFIGS } from "@/lib/seeds/reference/basePolicies";

/**
 * 2027 Italian Republic general government fiscal book (EUR, authored directly).
 * Population, GDP, gross debt, growth, and inflation align with
 * `NATIONAL_FIGURES_2027.IT`. Spending retains the pension-heavy Italian mix
 * (socialSecurity leads), with SSN healthcare, education, PNRR-backed
 * infrastructure, NATO defense commitment, and regional equalization transfers.
 * `taxBaseRatios`, `baselineSpendingByCategory` keys, and `creditRating` match
 * the 2019 Italian row so eurozone conformance checks remain exact.
 */
const { population, gdp, grossDebt, realGrowth, inflation, fiscal } = NATIONAL_FIGURES_2027.IT;
const debtPrincipal = Math.round((gdp * grossDebt) / 100);
const interestShare = Math.max(0, fiscal.primaryBalance - fiscal.overallBalance);
const interestRate = Number((interestShare / grossDebt).toFixed(4));
const primarySpending = Math.max(
  0,
  (gdp * fiscal.expenditure) / 100 - debtPrincipal * interestRate
);

export const IT_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "IT",
  countryId: "IT",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "EUR",
  economicFactors: {
    gdpGrowth: realGrowth,
    wageGrowth: Number((inflation + realGrowth / 2).toFixed(1)),
    inflationRate: inflation,
    tradeGrowth: 1.4,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.16,
    corporateProfits: 0.09,
    wagesAndSalaries: 0.42,
    importValue: 0.18,
    taxableSales: 0.32,
  },
  // Excise duties, IRAP regional production tax, property levies, and EU transfers.
  otherRevenue: Math.round(gdp * 0.068),
  debt: {
    principal: debtPrincipal,
    interestRate,
    ceiling: Math.round(debtPrincipal * 1.25),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    socialSecurity: Math.round(primarySpending * 0.4),
    healthcare: Math.round(primarySpending * 0.16),
    education: Math.round(primarySpending * 0.1),
    defense: Math.round(primarySpending * 0.04),
    infrastructure: Math.round(primarySpending * 0.1),
    other: Math.round(primarySpending * 0.13),
  },
  baselineStateGrants: Math.round(primarySpending * 0.07),
  policyDefaults: COUNTRY_POLICY_CONFIGS.it.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS.it.optionIndexes,
  seedTaxRatesOverride: {
    incomeTax: 35,
    domesticCorporateTax: 24,
    foreignCorporateTax: 24,
    payrollTax: 30,
    tariffs: 2,
    salesTax: 22,
  },
  taxPolicyIds: {
    incomeTax: "it_income_tax",
    domesticCorporateTax: "it_corporate_tax",
    payrollTax: "it_social_charges",
    tariffs: "it_customs_tariff",
    salesTax: "it_vat",
  },
};
