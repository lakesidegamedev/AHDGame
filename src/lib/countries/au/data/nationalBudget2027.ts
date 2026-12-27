import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { auRegions2027 } from "./auRegions2027";

/**
 * 2027 Commonwealth of Australia fiscal book (continuity calibration, AUD).
 * Population and GDP sum directly from `auRegions2027`. Spending lines align
 * with the 13 statutory levers in `auLegislationTypes.ts` and
 * `expanded2027Legislation.ts` via `calibratedSpendingBaseline`.
 */
const population = auRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = auRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const AU_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "AU",
  countryId: "AU",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "AUD",
  economicFactors: {
    gdpGrowth: 2.1,
    wageGrowth: 3.4,
    inflationRate: 2.8,
    tradeGrowth: 2.6,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.48,
    corporateProfits: 0.22,
    wagesAndSalaries: 0.46,
    importValue: 0.18,
    taxableSales: 0.42,
  },
  // Non-tax Commonwealth receipts: resource rent taxes, mining/LNG royalties,
  // Future Fund earnings, and excise duties (~5.0% of GDP).
  otherRevenue: Math.round(gdp * 0.05),
  debt: {
    principal: Math.round(gdp * 0.495),
    interestRate: 0.041,
    ceiling: Math.round(gdp * 0.8),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "AAA",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.022),
    socialSecurity: Math.round(gdp * 0.105),
    healthcare: Math.round(gdp * 0.068),
    education: Math.round(gdp * 0.045),
    infrastructure: Math.round(gdp * 0.032),
    other: Math.round(gdp * 0.042),
  },
  baselineStateGrants: Math.round(gdp * 0.045),
  calibratedSpendingBaseline: true,
  policyDefaults: {},
  policyOptionOverrides: {
    au_income_tax_rate: 2,
    au_company_tax: 2,
    au_foreign_company_tax: 2,
    au_gst_tax: 2,
    au_super_payroll_tax: 2,
    au_customs_tariff: 2,
    au_aukus_defence_funding: 2,
    au_medicare_funding: 2,
    au_higher_ed_schools_funding: 2,
    au_age_pension_ndis: 2,
    au_nation_building_infra: 2,
    au_commonwealth_administration: 2,
    au_gst_state_grants: 2,
  },
  seedTaxRatesOverride: {
    incomeTax: 24,
    domesticCorporateTax: 30,
    foreignCorporateTax: 30,
    payrollTax: 5,
    tariffs: 2,
    salesTax: 10,
  },
  taxPolicyIds: {
    incomeTax: "au_income_tax_rate",
    domesticCorporateTax: "au_company_tax",
    foreignCorporateTax: "au_foreign_company_tax",
    payrollTax: "au_super_payroll_tax",
    tariffs: "au_customs_tariff",
    salesTax: "au_gst_tax",
  },
};
