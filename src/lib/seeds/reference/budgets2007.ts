import type { NationalBudgetSeedConfig } from "./budgets";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";

interface BudgetAnchor2007 {
  readonly currencyCode: CurrencyCode;
  readonly population: number;
  readonly gdp: number;
  readonly expenditure: number;
  readonly revenue: number;
  readonly debtPrincipal: number;
  readonly interestRate: number;
  readonly creditRating: NationalBudgetSeedConfig["creditRating"];
}

/**
 * 2007 general-government budget anchors from IMF WEO (October 2026 vintage).
 * All eurozone members (including Greece, member since 2001) are natively in
 * EUR; Turkey is in post-2005 new lira (TRY).
 */
export const NATIONAL_BUDGET_ANCHORS_2007: Readonly<Record<string, BudgetAnchor2007>> = {
  UK: {
    currencyCode: "GBP",
    population: 61_319_000,
    gdp: 1_546_393_000_000,
    expenditure: 595_602_000_000,
    revenue: 554_767_000_000,
    debtPrincipal: 666_880_000_000,
    interestRate: 0.05,
    creditRating: "AAA",
  },
  DE: {
    currencyCode: "EUR",
    population: 80_993_000,
    gdp: 2_542_220_000_000,
    expenditure: 1_106_879_000_000,
    revenue: 1_110_816_000_000,
    debtPrincipal: 1_619_065_000_000,
    interestRate: 0.042,
    creditRating: "AAA",
  },
  JP: {
    currencyCode: "JPY",
    population: 127_757_000,
    gdp: 544_571_000_000_000,
    expenditure: 178_634_600_000_000,
    revenue: 163_070_600_000_000,
    debtPrincipal: 819_298_896_000_000,
    interestRate: 0.017,
    creditRating: "AA",
  },
  // WEO general government includes only part of social security funds.
  CN: {
    currencyCode: "CNY",
    population: 1_321_290_000,
    gdp: 27_417_970_000_000,
    expenditure: 4_909_835_000_000,
    revenue: 4_925_778_000_000,
    debtPrincipal: 7_888_937_000_000,
    interestRate: 0.042,
    creditRating: "A",
  },
  // Ratios use GDP; multinational profit flows inflated Irish GDP above GNP (~15% lower).
  IE: {
    currencyCode: "EUR",
    population: 4_445_000,
    gdp: 196_942_000_000,
    expenditure: 70_236_000_000,
    revenue: 70_764_000_000,
    debtPrincipal: 47_195_000_000,
    interestRate: 0.043,
    creditRating: "AAA",
  },
  BR: {
    currencyCode: "BRL",
    population: 189_459_000,
    gdp: 2_720_263_000_000,
    expenditure: 1_097_796_000_000,
    revenue: 1_025_432_000_000,
    debtPrincipal: 1_714_436_000_000,
    interestRate: 0.11,
    creditRating: "BB",
  },
  // Gross debt collapse vs 1999 (5.764% GDP) reflects the 2005-06 Paris Club exit.
  NG: {
    currencyCode: "NGN",
    population: 152_833_000,
    gdp: 46_464_410_000_000,
    expenditure: 5_983_497_000_000,
    revenue: 5_615_141_000_000,
    debtPrincipal: 2_678_015_000_000,
    interestRate: 0.12,
    creditRating: "BB",
  },
  SE: {
    currencyCode: "SEK",
    population: 9_183_000,
    gdp: 3_312_135_000_000,
    expenditure: 1_605_194_000_000,
    revenue: 1_716_746_000_000,
    debtPrincipal: 1_301_073_000_000,
    interestRate: 0.042,
    creditRating: "AAA",
  },
  // Post-2005 new Turkish lira (TRY = TRL / 1,000,000).
  TR: {
    currencyCode: "TRY",
    population: 70_158_000,
    gdp: 892_805_000_000,
    expenditure: 292_003_000_000,
    revenue: 279_790_000_000,
    debtPrincipal: 331_504_000_000,
    interestRate: 0.14,
    creditRating: "BB",
  },
  AT: {
    currencyCode: "EUR",
    population: 8_295_000,
    gdp: 282_208_000_000,
    expenditure: 140_313_000_000,
    revenue: 135_910_000_000,
    debtPrincipal: 185_730_000_000,
    interestRate: 0.043,
    creditRating: "AAA",
  },
  // Peak housing boom: +1.883% GDP surplus and 35.698% debt ratio.
  ES: {
    currencyCode: "EUR",
    population: 45_669_000,
    gdp: 1_077_541_000_000,
    expenditure: 422_204_000_000,
    revenue: 442_491_000_000,
    debtPrincipal: 384_662_000_000,
    interestRate: 0.043,
    creditRating: "AAA",
  },
  FI: {
    currencyCode: "EUR",
    population: 5_277_000,
    gdp: 187_059_000_000,
    expenditure: 87_320_000_000,
    revenue: 96_889_000_000,
    debtPrincipal: 63_425_000_000,
    interestRate: 0.043,
    creditRating: "AAA",
  },
  FR: {
    currencyCode: "EUR",
    population: 63_601_000,
    gdp: 1_937_876_000_000,
    expenditure: 1_039_300_000_000,
    revenue: 981_352_000_000,
    debtPrincipal: 1_268_859_000_000,
    interestRate: 0.043,
    creditRating: "AAA",
  },
  // Current WEO vintage reflects post-2009 revisions (-6.807% deficit, 104.6% debt).
  GR: {
    currencyCode: "EUR",
    population: 11_036_000,
    gdp: 229_283_000_000,
    expenditure: 109_528_000_000,
    revenue: 93_921_000_000,
    debtPrincipal: 239_915_000_000,
    interestRate: 0.045,
    creditRating: "A",
  },
  IT: {
    currencyCode: "EUR",
    population: 58_511_000,
    gdp: 1_621_716_000_000,
    expenditure: 755_725_000_000,
    revenue: 734_222_000_000,
    debtPrincipal: 1_677_897_000_000,
    interestRate: 0.045,
    creditRating: "AA",
  },
};

const MIN_PROGRAM_SPENDING_GDP_SHARE = 0.085;
const MAX_PROGRAM_SPENDING_GDP_SHARE = 0.65;

/**
 * Projects country policy/tax templates onto sourced 2007 WEO fiscal aggregates
 * in each country's native 2007 currency.
 */
export function buildNationalBudgets2007(
  baseConfigs: readonly NationalBudgetSeedConfig[]
): NationalBudgetSeedConfig[] {
  return baseConfigs.map((base) => {
    const anchor = NATIONAL_BUDGET_ANCHORS_2007[base.countryId];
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
      fiscalYear: 2007,
      sourceFiscalYear: undefined,
      currencyCode: anchor.currencyCode,
      population: anchor.population,
      gdp: anchor.gdp,
      otherRevenue: Math.max(0, Math.round(anchor.revenue * 0.14)),
      debt: {
        principal: anchor.debtPrincipal,
        interestRate: anchor.interestRate,
        ceiling: Math.round(anchor.debtPrincipal * 1.5),
        ceilingLastRaisedYear: 2007,
      },
      creditRating: anchor.creditRating,
      baselineSpendingByCategory,
      baselineStateGrants,
      ...(policyRevenueConfigs ? { policyRevenueConfigs } : {}),
    };
  });
}
