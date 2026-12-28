import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { saRegions2027 } from "./saRegions2027";

/**
 * 2027 Kingdom of Saudi Arabia national fiscal book (continuity calibration, SAR).
 * Low personal/corporate taxation offset by substantial hydrocarbon & sovereign
 * wealth non-tax revenue (`otherRevenue`). Population and GDP sum directly from
 * `saRegions2027`.
 */
const population = saRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = saRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const SA_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "SA",
  countryId: "SA",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "SAR",
  economicFactors: {
    gdpGrowth: 3.1,
    wageGrowth: 3.2,
    inflationRate: 2.2,
    tradeGrowth: 3.6,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.44,
    corporateProfits: 0.24,
    wagesAndSalaries: 0.4,
    importValue: 0.22,
    taxableSales: 0.46,
  },
  otherRevenue: Math.round(gdp * 0.16),
  debt: {
    principal: Math.round(gdp * 0.3),
    interestRate: 0.048,
    ceiling: Math.round(gdp * 0.6),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "A",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.068),
    publicSafety: Math.round(gdp * 0.024),
    socialSecurity: Math.round(gdp * 0.044),
    healthcare: Math.round(gdp * 0.048),
    education: Math.round(gdp * 0.052),
    infrastructure: Math.round(gdp * 0.018),
    energyAndWater: Math.round(gdp * 0.016),
    economicDiversification: Math.round(gdp * 0.014),
    transportAndPorts: Math.round(gdp * 0.01),
    foreignAffairs: Math.round(gdp * 0.006),
    generalAdministration: Math.round(gdp * 0.008),
    other: Math.round(gdp * 0.006),
  },
  baselineStateGrants: Math.round(gdp * 0.02),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 0,
    domesticCorporateTax: 20,
    foreignCorporateTax: 20,
    payrollTax: 9,
    tariffs: 5,
    salesTax: 15,
  },
  taxPolicyIds: {},
};
