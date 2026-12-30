import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { ukrRegions2027 } from "./ukrRegions2027";

/**
 * Wartime 2027 Ukrainian fiscal book (continuity calibration, NOT a published
 * enacted budget). GDP and population sum directly from `ukrRegions2027`.
 * Reflects elevated defense expenditure (~26% of GDP), external support in
 * `otherRevenue`, and wartime debt burden (~95% of GDP) in UAH.
 *
 * Partners cover about a fifth of GDP: the EU's 2026-27 support loan is repaid
 * only out of reparations, so it is booked with the grants as a receipt.
 */
const population = ukrRegions2027.reduce((sum, r) => sum + (r.population ?? 0), 0);
const gdp = ukrRegions2027.reduce((sum, r) => sum + (r.gdp ?? 0), 0) * 1_000_000;

export const UKR_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "UKR",
  countryId: "UKR",
  fiscalYear: 2027,
  population,
  gdp,
  currencyCode: "UAH",
  economicFactors: {
    gdpGrowth: 3.2,
    wageGrowth: 10.5,
    inflationRate: 7.5,
    tradeGrowth: 1.8,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.36,
    corporateProfits: 0.14,
    wagesAndSalaries: 0.38,
    importValue: 0.32,
    taxableSales: 0.58,
  },
  // Customs and fees (~4% of GDP) plus external budget support (~20%).
  otherRevenue: Math.round(gdp * 0.24),
  debt: {
    principal: Math.round(gdp * 0.95),
    interestRate: 0.085,
    ceiling: Math.round(gdp * 1.15),
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "CCC",
  baselineSpendingByCategory: {
    defense: Math.round(gdp * 0.26),
    socialSecurity: Math.round(gdp * 0.11),
    healthcare: Math.round(gdp * 0.045),
    education: Math.round(gdp * 0.04),
    infrastructure: Math.round(gdp * 0.045),
    other: Math.round(gdp * 0.06),
  },
  baselineStateGrants: Math.round(gdp * 0.025),
  policyDefaults: {},
  policyOptionOverrides: {},
  skipLegacyLegislation: true,
  seedTaxRatesOverride: {
    incomeTax: 18,
    domesticCorporateTax: 18,
    foreignCorporateTax: 18,
    payrollTax: 22,
    tariffs: 5,
    salesTax: 20,
  },
  taxPolicyIds: {
    incomeTax: "ukr.tax.incomeTax",
    domesticCorporateTax: "ukr.tax.domesticCorporateTax",
    foreignCorporateTax: "ukr.tax.foreignCorporateTax",
    payrollTax: "ukr.tax.payrollTax",
    tariffs: "ukr.tax.tariffs",
    salesTax: "ukr.tax.salesTax",
  },
};
