import type { NationalBudgetSeedConfig } from "./budgets";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";

interface BudgetAnchor1999 {
  readonly currencyCode: CurrencyCode;
  readonly population: number;
  readonly gdp: number;
  readonly expenditure: number;
  readonly revenue: number;
  readonly debtPrincipal: number;
  readonly interestRate: number;
  readonly creditRating: NationalBudgetSeedConfig["creditRating"];
}

const eurToLegacy = (eurMillions: number, perEur: number): number =>
  Math.round(eurMillions * perEur * 1_000_000);

/**
 * 1999 general-government budget anchors from IMF WEO (October 2026 vintage).
 * Non-DE eurozone members convert EUR book-money figures to legacy cash units at
 * irrevocable ECB parities so seed currency codes match 1999 legal tender.
 */
export const NATIONAL_BUDGET_ANCHORS_1999: Readonly<Record<string, BudgetAnchor1999>> = {
  UK: {
    currencyCode: "GBP",
    population: 58_684_000,
    gdp: 1_042_219_000_000,
    expenditure: 353_134_000_000,
    revenue: 361_111_000_000,
    debtPrincipal: 421_574_000_000,
    interestRate: 0.055,
    creditRating: "AAA",
  },
  // DE is exempt in currencyValidity.ts and stays on EUR-equivalent accounting units.
  DE: {
    currencyCode: "EUR",
    population: 81_423_000,
    gdp: 2_077_240_000_000,
    expenditure: 1_007_187_000_000,
    revenue: 968_416_000_000,
    debtPrincipal: 1_253_598_000_000,
    interestRate: 0.045,
    creditRating: "AAA",
  },
  JP: {
    currencyCode: "JPY",
    population: 126_587_000,
    gdp: 534_107_000_000_000,
    expenditure: 187_816_900_000_000,
    revenue: 152_163_100_000_000,
    debtPrincipal: 606_471_813_000_000,
    interestRate: 0.018,
    creditRating: "AAA",
  },
  // WEO general government excludes most social security funds in this era.
  CN: {
    currencyCode: "CNY",
    population: 1_257_860_000,
    gdp: 9_137_890_000_000,
    expenditure: 1_353_667_000_000,
    revenue: 1_144_408_000_000,
    debtPrincipal: 1_969_745_000_000,
    interestRate: 0.045,
    creditRating: "BBB",
  },
  IE: {
    currencyCode: "IEP",
    population: 3_773_000,
    gdp: eurToLegacy(92_791, 0.787564),
    expenditure: eurToLegacy(30_165, 0.787564),
    revenue: eurToLegacy(33_447, 0.787564),
    debtPrincipal: eurToLegacy(43_213, 0.787564),
    interestRate: 0.048,
    creditRating: "AA",
  },
  // Expenditure/revenue from WEO April 2023 vintage (same GDP base). Gross debt
  // is unavailable before 2000 in all WEO vintages; 2000 ratio (62.2%) is used as proxy.
  BR: {
    currencyCode: "BRL",
    population: 171_256_000,
    gdp: 1_087_711_000_000,
    expenditure: 432_210_000_000,
    revenue: 374_645_000_000,
    debtPrincipal: Math.round(1_087_711_000_000 * 0.622),
    interestRate: 0.14,
    creditRating: "B",
  },
  // Population is a UN-modelled estimate (no census between 1991 and 2006).
  // Official FX basis matches WEO; interestRate keeps program spending above 8% of GDP.
  NG: {
    currencyCode: "NGN",
    population: 121_347_000,
    gdp: 7_473_876_000_000,
    expenditure: 1_114_942_000_000,
    revenue: 1_011_000_000_000,
    debtPrincipal: 3_446_484_000_000,
    interestRate: 0.12,
    creditRating: "B",
  },
  SE: {
    currencyCode: "SEK",
    population: 8_861_000,
    gdp: 2_266_528_000_000,
    expenditure: 1_251_880_000_000,
    revenue: 1_265_427_000_000,
    debtPrincipal: 1_366_397_000_000,
    interestRate: 0.05,
    creditRating: "AAA",
  },
  // Pre-2005 lira (TRL): 107.491 quadrillion TRL (107,491,000,000M TRL; matches
  // $254.3B at 418,783 TRL/USD). WEO has no 1999 gross debt, expenditure, or revenue;
  // net debt is WEO 1999 (60.827% GDP) and exp/rev use WEO 2000 ratios (39.41% / 31.05%).
  TR: {
    currencyCode: "TRL",
    population: 63_364_000,
    gdp: 107_491_000_000_000_000,
    expenditure: Math.round(107_491_000_000_000_000 * 0.3941),
    revenue: Math.round(107_491_000_000_000_000 * 0.3105),
    debtPrincipal: 65_383_000_000_000_000,
    interestRate: 0.22,
    creditRating: "B",
  },
  AT: {
    currencyCode: "ATS",
    population: 7_992_000,
    gdp: eurToLegacy(203_065, 13.7603),
    expenditure: eurToLegacy(102_547, 13.7603),
    revenue: eurToLegacy(97_210, 13.7603),
    debtPrincipal: eurToLegacy(124_559, 13.7603),
    interestRate: 0.046,
    creditRating: "AAA",
  },
  ES: {
    currencyCode: "ESP",
    population: 40_325_000,
    gdp: eurToLegacy(595_242, 166.386),
    expenditure: eurToLegacy(237_851, 166.386),
    revenue: eurToLegacy(230_469, 166.386),
    debtPrincipal: eurToLegacy(362_223, 166.386),
    interestRate: 0.047,
    creditRating: "AA",
  },
  FI: {
    currencyCode: "FIM",
    population: 5_160_000,
    gdp: eurToLegacy(126_888, 5.94573),
    expenditure: eurToLegacy(63_349, 5.94573),
    revenue: eurToLegacy(65_374, 5.94573),
    debtPrincipal: eurToLegacy(55_857, 5.94573),
    interestRate: 0.047,
    creditRating: "AA",
  },
  FR: {
    currencyCode: "FRF",
    population: 60_123_000,
    gdp: eurToLegacy(1_395_148, 6.55957),
    expenditure: eurToLegacy(748_600, 6.55957),
    revenue: eurToLegacy(727_045, 6.55957),
    debtPrincipal: eurToLegacy(856_944, 6.55957),
    interestRate: 0.046,
    creditRating: "AAA",
  },
  // Greece did not adopt EUR until 2001; WEO EUR figures are converted at 340.750 GRD/EUR.
  GR: {
    currencyCode: "GRD",
    population: 10_748_000,
    gdp: 43_843_621_000_000,
    expenditure: 21_040_971_800_000,
    revenue: 18_399_818_500_000,
    debtPrincipal: 45_090_084_500_000,
    interestRate: 0.063,
    creditRating: "BBB",
  },
  IT: {
    currencyCode: "ITL",
    population: 56_909_000,
    gdp: eurToLegacy(1_177_549, 1936.27),
    expenditure: eurToLegacy(554_351, 1936.27),
    revenue: eurToLegacy(533_453, 1936.27),
    debtPrincipal: eurToLegacy(1_331_321, 1936.27),
    interestRate: 0.047,
    creditRating: "AA",
  },
};

const MIN_PROGRAM_SPENDING_GDP_SHARE = 0.085;
const MAX_PROGRAM_SPENDING_GDP_SHARE = 0.65;

/**
 * Projects 1991 country policy/tax templates onto sourced 1999 WEO fiscal
 * aggregates without duplicating policy wiring.
 */
export function buildNationalBudgets1999(
  base1991Configs: readonly NationalBudgetSeedConfig[]
): NationalBudgetSeedConfig[] {
  return base1991Configs.map((base) => {
    const anchor = NATIONAL_BUDGET_ANCHORS_1999[base.countryId];
    if (!anchor) return base;

    const rawProgramSpending = anchor.expenditure - anchor.debtPrincipal * anchor.interestRate;
    const targetProgramSpending = Math.round(
      Math.min(
        anchor.gdp * MAX_PROGRAM_SPENDING_GDP_SHARE,
        Math.max(anchor.gdp * MIN_PROGRAM_SPENDING_GDP_SHARE, rawProgramSpending)
      )
    );

    const oldSpendingEntries = Object.entries(base.baselineSpendingByCategory);
    const oldProgramTotal =
      oldSpendingEntries.reduce((sum, [, amount]) => sum + amount, 0) + base.baselineStateGrants;
    const scaleSpending = (amount: number) =>
      oldProgramTotal > 0 ? Math.round((amount / oldProgramTotal) * targetProgramSpending) : 0;

    const baselineSpendingByCategory = Object.fromEntries(
      oldSpendingEntries.map(([category, amount]) => [category, scaleSpending(amount)])
    );
    const baselineStateGrants = scaleSpending(base.baselineStateGrants);

    const gdpPerCapitaRatio = anchor.gdp / anchor.population / (base.gdp / base.population);
    const policyRevenueConfigs = base.policyRevenueConfigs?.map((row) =>
      row.annualRevenuePerCapitaByOptionIndex
        ? {
            ...row,
            annualRevenuePerCapitaByOptionIndex: row.annualRevenuePerCapitaByOptionIndex.map(
              (amount) => Math.max(1, Math.round(amount * gdpPerCapitaRatio))
            ),
          }
        : row
    );

    return {
      ...base,
      budgetId: base.countryId,
      fiscalYear: 1999,
      sourceFiscalYear: undefined,
      currencyCode: anchor.currencyCode,
      population: anchor.population,
      gdp: anchor.gdp,
      otherRevenue: Math.max(0, Math.round(anchor.revenue * 0.12)),
      debt: {
        principal: anchor.debtPrincipal,
        interestRate: anchor.interestRate,
        ceiling: Math.round(anchor.debtPrincipal * 1.5),
        ceilingLastRaisedYear: 1999,
      },
      creditRating: anchor.creditRating,
      baselineSpendingByCategory,
      baselineStateGrants,
      ...(policyRevenueConfigs ? { policyRevenueConfigs } : {}),
    };
  });
}
