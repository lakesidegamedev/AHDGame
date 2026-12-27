import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { inRegions2027 } from "./inRegions2027";

/**
 * 2027 Republic of India Union fiscal book (continuity calibration, INR).
 * Population and GDP sum directly from `inRegions2027`. Spending lines align
 * with the 13 statutory levers in `inLegislationTypes.ts` and
 * `expanded2027Legislation.ts` via `calibratedSpendingBaseline`.
 */
const population = inRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = inRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const IN_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "IN",
  countryId: "IN",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "INR",
  economicFactors: {
    gdpGrowth: 6.5,
    wageGrowth: 9.0,
    inflationRate: 4.5,
    tradeGrowth: 5.5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.35,
    corporateProfits: 0.16,
    wagesAndSalaries: 0.32,
    importValue: 0.22,
    taxableSales: 0.52,
  },
  // Non-tax Union receipts: RBI surplus transfer, PSU dividends, spectrum fees,
  // disinvestment proceeds, and railway/toll charges (~3.0% of GDP).
  otherRevenue: Math.round(gdp * 0.03),
  debt: {
    principal: Math.round(gdp * 0.82),
    interestRate: 0.072,
    ceiling: Math.round(gdp * 1.1),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BBB",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.021),
    socialSecurity: Math.round(gdp * 0.055),
    healthcare: Math.round(gdp * 0.025),
    education: Math.round(gdp * 0.03),
    infrastructure: Math.round(gdp * 0.045),
    other: Math.round(gdp * 0.042),
  },
  baselineStateGrants: Math.round(gdp * 0.032),
  calibratedSpendingBaseline: true,
  policyDefaults: {},
  policyOptionOverrides: {
    in_income_tax_rate: 2,
    in_corporate_tax: 2,
    in_foreign_corporate_tax: 2,
    in_gst_tax: 2,
    in_epfo_payroll_tax: 2,
    in_customs_tariff: 2,
    in_defence_modernisation: 2,
    in_ayushman_bharat_health: 2,
    in_nep_education_funding: 2,
    in_mgnrega_social_protection: 2,
    in_pm_gati_shakti_infra: 2,
    in_union_administration: 2,
    in_finance_commission_grants: 2,
  },
  seedTaxRatesOverride: {
    incomeTax: 12,
    domesticCorporateTax: 22,
    foreignCorporateTax: 22,
    payrollTax: 6,
    tariffs: 8,
    salesTax: 15,
  },
  taxPolicyIds: {
    incomeTax: "in_income_tax_rate",
    domesticCorporateTax: "in_corporate_tax",
    foreignCorporateTax: "in_foreign_corporate_tax",
    payrollTax: "in_epfo_payroll_tax",
    tariffs: "in_customs_tariff",
    salesTax: "in_gst_tax",
  },
};
