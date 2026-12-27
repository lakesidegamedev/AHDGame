import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { irRegions2027 } from "./irRegions2027";

/**
 * 2027 Islamic Republic of Iran national fiscal book (continuity calibration, IRR).
 * Sanctioned energy-export economy with elevated inflation/interest rates and
 * hydrocarbon non-tax receipts (`otherRevenue`). Population and GDP sum directly
 * from `irRegions2027`.
 */
const population = irRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = irRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const IR_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "IR",
  countryId: "IR",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "IRR",
  economicFactors: {
    gdpGrowth: 1.8,
    wageGrowth: 24.0,
    inflationRate: 28.0,
    tradeGrowth: 1.5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.36,
    corporateProfits: 0.16,
    wagesAndSalaries: 0.32,
    importValue: 0.16,
    taxableSales: 0.4,
  },
  otherRevenue: Math.round(gdp * 0.08),
  debt: {
    principal: Math.round(gdp * 0.36),
    interestRate: 0.23,
    ceiling: Math.round(gdp * 0.7),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "CCC",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.035),
    internalSecurity: Math.round(gdp * 0.016),
    socialSecurity: Math.round(gdp * 0.045),
    energySubsidies: Math.round(gdp * 0.032),
    healthcare: Math.round(gdp * 0.026),
    education: Math.round(gdp * 0.028),
    infrastructure: Math.round(gdp * 0.012),
    industrialDevelopment: Math.round(gdp * 0.008),
    agriculture: Math.round(gdp * 0.005),
    foreignAffairs: Math.round(gdp * 0.003),
    generalAdministration: Math.round(gdp * 0.004),
    other: Math.round(gdp * 0.003),
  },
  baselineStateGrants: Math.round(gdp * 0.015),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 12,
    domesticCorporateTax: 25,
    foreignCorporateTax: 25,
    payrollTax: 7,
    tariffs: 12,
    salesTax: 10,
  },
  taxPolicyIds: {},
};
