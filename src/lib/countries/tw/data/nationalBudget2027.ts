import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { twRegions2027 } from "./twRegions2027";

/**
 * 2027 Taiwan central government fiscal book (continuity calibration, TWD).
 * Population and GDP sum directly from `twRegions2027`. Spending lines align
 * with the 13 statutory levers in `twLegislationTypes.ts` and
 * `expanded2027Legislation.ts` via `calibratedSpendingBaseline`.
 */
const population = twRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = twRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const TW_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "TW",
  countryId: "TW",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "TWD",
  economicFactors: {
    gdpGrowth: 3.1,
    wageGrowth: 3.5,
    inflationRate: 1.9,
    tradeGrowth: 4.5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.5,
    corporateProfits: 0.18,
    wagesAndSalaries: 0.44,
    importValue: 0.45,
    taxableSales: 0.52,
  },
  // Non-tax central receipts: CBC surplus transfer, SOE dividends, securities
  // transaction fees, and spectrum auctions (~2.5% of GDP).
  otherRevenue: Math.round(gdp * 0.025),
  debt: {
    principal: Math.round(gdp * 0.31),
    interestRate: 0.021,
    ceiling: Math.round(gdp * 0.55),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "AA",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.026),
    socialSecurity: Math.round(gdp * 0.068),
    healthcare: Math.round(gdp * 0.042),
    education: Math.round(gdp * 0.036),
    infrastructure: Math.round(gdp * 0.024),
    other: Math.round(gdp * 0.028),
  },
  baselineStateGrants: Math.round(gdp * 0.018),
  calibratedSpendingBaseline: true,
  policyDefaults: {},
  policyOptionOverrides: {
    tw_income_tax_rate: 2,
    tw_corporate_income_tax: 2,
    tw_foreign_corporate_tax: 2,
    tw_business_vat_tax: 2,
    tw_labor_insurance_payroll: 2,
    tw_customs_tariff: 2,
    tw_self_reliant_defense: 2,
    tw_nhi_health_funding: 2,
    tw_education_talent_funding: 2,
    tw_social_safety_net: 2,
    tw_forward_looking_infra: 2,
    tw_executive_yuan_admin: 2,
    tw_local_tax_allocation: 2,
  },
  seedTaxRatesOverride: {
    incomeTax: 14,
    domesticCorporateTax: 20,
    foreignCorporateTax: 20,
    payrollTax: 7,
    tariffs: 2.5,
    salesTax: 5,
  },
  taxPolicyIds: {
    incomeTax: "tw_income_tax_rate",
    domesticCorporateTax: "tw_corporate_income_tax",
    foreignCorporateTax: "tw_foreign_corporate_tax",
    payrollTax: "tw_labor_insurance_payroll",
    tariffs: "tw_customs_tariff",
    salesTax: "tw_business_vat_tax",
  },
};
