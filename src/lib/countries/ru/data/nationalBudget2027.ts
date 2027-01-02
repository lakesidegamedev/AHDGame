import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { ruRegions2027 } from "./ruRegions2027";

/**
 * 2027 Russian Federation consolidated fiscal book (RUB, wartime continuity
 * calibration). Population and GDP sum directly from `ruRegions2027`
 * (146.12M people, RUB 201.152T nominal GDP).
 *
 * Reflects post-2025 Russian fiscal structure rather than generic CEE defaults:
 * - Progressive personal income tax (effective 15% anchor after the 13-22% scale).
 * - Corporate profit tax raised to 25% in January 2025.
 * - Elevated defense and national security outlays (~7.5% of GDP) alongside
 *   pension/social commitments, healthcare, education, and infrastructure.
 * - Hydrocarbon/mineral extraction taxes (NDPI) and export duties in `otherRevenue`.
 */
const population = ruRegions2027.reduce((sum, region) => sum + (region.population ?? 0), 0);
const gdp = ruRegions2027.reduce((sum, region) => sum + (region.gdp ?? 0), 0) * 1_000_000;
const debtPrincipal = Math.round(gdp * 0.235);
const interestRate = 0.11;

export const RU_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "RU",
  countryId: "RU",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "RUB",
  economicFactors: {
    gdpGrowth: 1.1,
    wageGrowth: 5.7,
    inflationRate: 4.6,
    tradeGrowth: 1.1,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.36,
    corporateProfits: 0.19,
    wagesAndSalaries: 0.36,
    importValue: 0.14,
    taxableSales: 0.56,
  },
  // Mineral extraction tax (NDPI), export duties, excise, and SOE dividends.
  otherRevenue: Math.round(gdp * 0.085),
  debt: {
    principal: debtPrincipal,
    interestRate,
    ceiling: Math.round(debtPrincipal * 1.5),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "BB",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.075),
    statePensions: Math.round(gdp * 0.075),
    welfare: Math.round(gdp * 0.03),
    healthcare: Math.round(gdp * 0.039),
    education: Math.round(gdp * 0.034),
    infrastructure: Math.round(gdp * 0.04),
    other: Math.round(gdp * 0.045),
  },
  baselineStateGrants: Math.round(gdp * 0.022),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 15,
    domesticCorporateTax: 25,
    foreignCorporateTax: 25,
    payrollTax: 28,
    tariffs: 5,
    salesTax: 20,
  },
  taxPolicyIds: {
    incomeTax: "ru.tax.incomeTax",
    domesticCorporateTax: "ru.tax.domesticCorporateTax",
    foreignCorporateTax: "ru.tax.foreignCorporateTax",
    payrollTax: "ru.tax.payrollTax",
    tariffs: "ru.tax.tariffs",
    salesTax: "ru.tax.salesTax",
  },
};
