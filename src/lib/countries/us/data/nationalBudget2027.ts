import type { NationalBudgetSeedConfig } from "@/lib/seeds/reference/budgets";
import { COUNTRY_POLICY_CONFIGS_2023 } from "@/lib/seeds/reference/basePolicies2023";

/**
 * Opening book from the US Treasury's fiscal 2026 Monthly Treasury Statement,
 * table 9. Each tax base is the published receipt over the opening rate, as a
 * share of GDP. Other revenue is customs, excise, estate and miscellaneous.
 * Interest is net: what the Treasury pays its own trust funds comes back to it.
 */
const GDP = 32_800_000_000_000;
const NET_INTEREST = 1_051_800_000_000;
const DEBT = 39_000_000_000_000;

export const US_NATIONAL_BUDGET_2027: NationalBudgetSeedConfig = {
  budgetId: "federal",
  countryId: "US",
  fiscalYear: 2027,
  population: 341_784_857,
  gdp: GDP,
  currencyCode: "USD",
  economicFactors: {
    gdpGrowth: 2.0,
    wageGrowth: 3.6,
    inflationRate: 2.4,
    tradeGrowth: 1.8,
    lastUpdated: new Date(0),
  },
  taxBaseRatios: {
    taxableIncome: 0.4338,
    corporateProfits: 0.0596,
    wagesAndSalaries: 0.3683,
    importValue: 0.1852,
    taxableSales: 0.5556,
  },
  // Residual customs, Federal Reserve remittances, and miscellaneous receipts
  // after breaking out federal excise ($104.96B at 4%) and estate ($35.424B at 6%)
  // so total FY2026 revenue remains $5,403.57B with zero double-counting.
  otherRevenue: 224_216_000_000,
  debt: {
    principal: DEBT,
    interestRate: NET_INTEREST / DEBT,
    ceiling: 41_000_000_000_000,
    ceilingLastRaisedYear: 2027,
  },
  creditRating: "AA",
  // The published functions are the opening book; the law catalogue is fitted to it.
  calibratedSpendingBaseline: true,
  baselineSpendingByCategory: {
    // Health $1,026bn and Medicare $1,073bn.
    healthcare: 2_098_200_000_000,
    defense: 965_200_000_000,
    socialSecurity: 1_667_100_000_000,
    education: 107_600_000_000,
    // Transportation $143bn and community and regional development $62bn.
    infrastructure: 205_300_000_000,
    // SNAP, SSI, refundable credits, unemployment insurance, and federal retirement.
    incomeSecurity: 665_000_000_000,
    // VA healthcare, disability compensation, and GI Bill benefits.
    veterans: 335_000_000_000,
    // DOJ, federal courts, federal law enforcement, and homeland security operations.
    justice: 86_000_000_000,
    // NASA, NSF, DOE science and energy programs, and environmental protection.
    scienceAndEnergy: 72_000_000_000,
    // HUD housing assistance and USDA farm and conservation programs.
    housingAndAgriculture: 68_000_000_000,
    // State Department, diplomatic operations, and international assistance.
    foreignAffairs: 62_000_000_000,
    // General government and commerce net of undistributed offsetting receipts.
    other: 12_600_000_000,
  },
  // Aid to the states is already inside the functions above.
  baselineStateGrants: 0,
  policyDefaults: COUNTRY_POLICY_CONFIGS_2023.us.defaults,
  policyOptionOverrides: COUNTRY_POLICY_CONFIGS_2023.us.optionIndexes,
  taxPolicyIds: {
    incomeTax: "us_federal_income_tax_rate",
    domesticCorporateTax: "us_federal_domestic_corporate_tax_rate",
    foreignCorporateTax: "us_federal_foreign_corporate_tax_rate",
    payrollTax: "us_federal_payroll_tax_rate",
    tariffs: "us_federal_tariff_rate",
    salesTax: "us_federal_sales_tax_rate",
  },
  taxRateOverrides: {
    exciseDuty: 4,
    estateTax: 6,
  },
};
