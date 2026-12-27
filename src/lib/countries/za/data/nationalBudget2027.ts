import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { zaRegions2027 } from "./zaRegions2027";

/**
 * 2027 Republic of South Africa national fiscal book (continuity calibration, ZAR).
 * Population and GDP sum directly from `zaRegions2027`.
 */
const population = zaRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = zaRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const ZA_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "ZA",
  countryId: "ZA",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "ZAR",
  economicFactors: {
    gdpGrowth: 1.8,
    wageGrowth: 4.8,
    inflationRate: 4.5,
    tradeGrowth: 2.5,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.44,
    corporateProfits: 0.16,
    wagesAndSalaries: 0.42,
    importValue: 0.28,
    taxableSales: 0.46,
  },
  otherRevenue: Math.round(gdp * 0.03),
  debt: {
    principal: Math.round(gdp * 0.74),
    interestRate: 0.095,
    ceiling: Math.round(gdp * 1.0),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BB",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.008),
    publicSafety: Math.round(gdp * 0.022),
    socialSecurity: Math.round(gdp * 0.052),
    healthcare: Math.round(gdp * 0.042),
    education: Math.round(gdp * 0.058),
    infrastructure: Math.round(gdp * 0.016),
    energyAndGrid: Math.round(gdp * 0.014),
    transportAndRail: Math.round(gdp * 0.01),
    housing: Math.round(gdp * 0.008),
    agriculture: Math.round(gdp * 0.005),
    generalAdministration: Math.round(gdp * 0.009),
    other: Math.round(gdp * 0.006),
  },
  baselineStateGrants: Math.round(gdp * 0.06),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 24,
    domesticCorporateTax: 27,
    foreignCorporateTax: 27,
    payrollTax: 2,
    tariffs: 6,
    salesTax: 15,
  },
  taxPolicyIds: {},
};
