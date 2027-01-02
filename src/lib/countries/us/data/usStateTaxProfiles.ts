import {
  DEFAULT_INCOME_POPULATION,
  aggregateIncomeTaxRate,
  incomeBaseShares,
  initializeIncomeTaxRates,
} from "@/lib/budget/rules/incomeTaxTiers";
import { initializeCapitalGainsTaxRates } from "@/lib/budget/rules/capitalGainsTax";
import {
  GDP_STATE_ESTATE_VALUE_FACTOR,
  GDP_STATE_EXCISABLE_GOODS_FACTOR,
  computeStateRevenueFromBases,
} from "@/lib/budget/rules/stateRevenue";
import type { StateBudget, StateTaxRates } from "@/lib/db/types/budget";

export type UsStateSpendingCategory =
  | "education"
  | "healthcare"
  | "transportation"
  | "publicSafety"
  | "welfareAndHousing"
  | "pensionsAndBenefits"
  | "environmentAndEnergy"
  | "other";

export type UsStateSpendingShares = Readonly<Record<UsStateSpendingCategory, number>>;

export interface UsStateTaxProfile {
  stateId: string;
  taxRates: {
    incomeTaxLow: number;
    incomeTaxMiddle: number;
    incomeTaxHigh: number;
    capitalGainsTaxLow?: number;
    capitalGainsTaxMiddle?: number;
    capitalGainsTaxHigh?: number;
    salesTax: number;
    domesticCorporateTax: number;
    foreignCorporateTax: number;
    propertyTax: number;
    exciseTax: number;
    severanceTax: number;
    estateTax: number;
  };
  /** Share of state GDP in natural-resource extraction (used as severance base). */
  extractionGdpShare: number;
  /** Opening 8-category spending mix summing exactly to 1.0. */
  spendingShares: UsStateSpendingShares;
}

type RawRow = readonly [
  id: string,
  incLow: number,
  incMid: number,
  incHigh: number,
  sales: number,
  corp: number,
  prop: number,
  excise: number,
  severance: number,
  estate: number,
  extractionShare: number,
  mix: keyof typeof SPENDING_ARCHETYPES,
  cgOverride?: readonly [low: number, mid: number, high: number],
];

/**
 * Eight-category spending profiles authored in integer percentage points summing
 * to 100 so state spending splits reconcile without rounding drift.
 */
const SPENDING_ARCHETYPES = {
  coastalProgressive: shares(26, 26, 9, 8, 12, 9, 4, 6),
  northeastHighService: shares(27, 25, 10, 8, 11, 10, 3, 6),
  midwestBalanced: shares(29, 23, 12, 9, 9, 9, 3, 6),
  midwestHighPension: shares(27, 23, 11, 9, 9, 13, 2, 6),
  sunbeltGrowth: shares(31, 21, 14, 11, 8, 6, 3, 6),
  resourceFrontier: shares(25, 20, 17, 10, 7, 7, 7, 7),
  southernService: shares(28, 25, 12, 11, 9, 7, 2, 6),
  mountainWest: shares(30, 20, 15, 10, 7, 6, 6, 6),
  federalDistrict: shares(23, 26, 9, 11, 15, 7, 3, 6),
} as const;

function shares(
  education: number,
  healthcare: number,
  transportation: number,
  publicSafety: number,
  welfareAndHousing: number,
  pensionsAndBenefits: number,
  environmentAndEnergy: number,
  other: number
): UsStateSpendingShares {
  return {
    education: education / 100,
    healthcare: healthcare / 100,
    transportation: transportation / 100,
    publicSafety: publicSafety / 100,
    welfareAndHousing: welfareAndHousing / 100,
    pensionsAndBenefits: pensionsAndBenefits / 100,
    environmentAndEnergy: environmentAndEnergy / 100,
    other: other / 100,
  };
}

/**
 * Realistic opening tax schedules for all 50 US states plus the District of Columbia.
 * No-income-tax states (AK, FL, NV, NH, SD, TN, TX, WA, WY) open at 0% income tax;
 * WA carries a high-bracket capital gains levy. No-sales-tax states (AK, DE, MT, NH, OR)
 * open at 0% sales tax. Resource producers carry positive severance rates.
 */
const RAW_STATE_PROFILES: readonly RawRow[] = [
  ["AL", 2.0, 4.0, 5.0, 4.0, 6.5, 0.4, 4.5, 2.5, 0.0, 0.03, "southernService"],
  ["AK", 0.0, 0.0, 0.0, 0.0, 9.0, 1.2, 4.0, 12.0, 0.0, 0.14, "resourceFrontier"],
  ["AZ", 2.5, 2.5, 2.5, 5.5, 5.0, 0.6, 4.0, 2.0, 0.0, 0.03, "sunbeltGrowth"],
  ["AR", 2.0, 3.5, 4.0, 6.5, 4.5, 0.6, 5.0, 2.5, 0.0, 0.03, "southernService"],
  ["CA", 2.0, 6.5, 11.5, 7.5, 9.0, 0.7, 8.5, 1.0, 0.0, 0.02, "coastalProgressive"],
  ["CO", 4.5, 4.5, 4.5, 3.0, 4.5, 0.5, 4.5, 3.0, 0.0, 0.04, "mountainWest"],
  ["CT", 3.0, 5.5, 7.0, 6.5, 7.5, 1.8, 7.0, 0.0, 8.0, 0.01, "northeastHighService"],
  ["DE", 2.0, 5.0, 6.5, 0.0, 8.5, 0.6, 5.0, 0.0, 0.0, 0.01, "northeastHighService"],
  ["FL", 0.0, 0.0, 0.0, 6.0, 5.5, 0.9, 5.0, 0.0, 0.0, 0.015, "sunbeltGrowth"],
  ["GA", 5.5, 5.5, 5.5, 4.0, 5.5, 0.9, 4.5, 0.0, 0.0, 0.015, "sunbeltGrowth"],
  ["HI", 2.5, 7.0, 10.5, 4.0, 6.5, 0.3, 6.5, 0.0, 11.0, 0.01, "coastalProgressive"],
  ["ID", 5.5, 5.5, 5.5, 6.0, 5.5, 0.6, 5.0, 0.0, 0.0, 0.025, "mountainWest"],
  ["IL", 5.0, 5.0, 5.0, 6.5, 9.5, 2.1, 7.5, 0.0, 9.0, 0.015, "midwestHighPension"],
  ["IN", 3.0, 3.0, 3.0, 7.0, 5.0, 0.8, 5.5, 0.0, 0.0, 0.02, "midwestBalanced"],
  ["IA", 4.0, 4.0, 4.0, 6.0, 7.0, 1.5, 5.0, 0.0, 2.0, 0.02, "midwestBalanced"],
  ["KS", 3.0, 5.0, 5.5, 6.5, 6.5, 1.4, 4.5, 3.5, 0.0, 0.03, "midwestBalanced"],
  ["KY", 4.0, 4.0, 4.0, 6.0, 5.0, 0.8, 5.0, 3.0, 3.0, 0.035, "southernService"],
  ["LA", 3.0, 3.0, 3.0, 5.0, 5.5, 0.5, 4.5, 6.5, 0.0, 0.07, "resourceFrontier"],
  ["ME", 5.5, 6.5, 7.0, 5.5, 9.0, 1.2, 6.0, 0.0, 8.0, 0.015, "northeastHighService"],
  ["MD", 3.0, 4.5, 6.0, 6.0, 8.5, 1.0, 6.5, 0.0, 9.0, 0.01, "northeastHighService"],
  ["MA", 5.0, 5.0, 9.0, 6.5, 8.0, 1.1, 6.5, 0.0, 10.0, 0.01, "coastalProgressive"],
  ["MI", 4.5, 4.5, 4.5, 6.0, 6.0, 1.4, 5.5, 1.5, 0.0, 0.02, "midwestBalanced"],
  ["MN", 5.5, 7.0, 10.0, 7.0, 10.0, 1.1, 6.5, 1.5, 10.0, 0.02, "coastalProgressive"],
  ["MS", 4.5, 4.5, 4.5, 7.0, 5.0, 0.8, 4.0, 3.0, 0.0, 0.03, "southernService"],
  ["MO", 2.0, 4.0, 5.0, 4.5, 4.0, 0.9, 3.5, 0.0, 0.0, 0.02, "midwestBalanced"],
  ["MT", 4.5, 5.5, 6.0, 0.0, 6.5, 0.8, 4.5, 4.5, 0.0, 0.05, "resourceFrontier"],
  ["NE", 2.5, 4.5, 5.5, 5.5, 5.5, 1.6, 4.5, 0.0, 3.0, 0.02, "midwestBalanced"],
  ["NV", 0.0, 0.0, 0.0, 7.0, 0.5, 0.6, 5.5, 3.5, 0.0, 0.045, "sunbeltGrowth"],
  ["NH", 0.0, 0.0, 0.0, 0.0, 7.5, 1.9, 5.0, 0.0, 0.0, 0.01, "northeastHighService"],
  ["NJ", 2.0, 6.0, 10.0, 6.5, 11.5, 2.2, 7.0, 0.0, 4.0, 0.01, "midwestHighPension"],
  ["NM", 2.0, 4.5, 6.0, 5.0, 6.0, 0.7, 4.5, 7.5, 0.0, 0.1, "resourceFrontier"],
  ["NY", 4.0, 6.5, 10.5, 4.0, 7.5, 1.6, 8.0, 0.0, 10.0, 0.01, "coastalProgressive"],
  ["NC", 4.5, 4.5, 4.5, 5.0, 2.5, 0.8, 5.0, 0.0, 0.0, 0.015, "sunbeltGrowth"],
  ["ND", 1.0, 2.0, 2.5, 5.0, 4.5, 1.0, 4.0, 9.5, 0.0, 0.12, "resourceFrontier"],
  ["OH", 2.0, 3.0, 3.5, 6.0, 0.5, 1.5, 5.5, 1.5, 0.0, 0.025, "midwestBalanced"],
  ["OK", 1.5, 3.5, 4.5, 4.5, 4.0, 0.9, 4.5, 6.0, 0.0, 0.07, "resourceFrontier"],
  ["OR", 5.0, 8.0, 10.0, 0.0, 7.5, 0.9, 6.5, 0.0, 10.0, 0.015, "coastalProgressive"],
  ["PA", 3.0, 3.0, 3.0, 6.0, 8.0, 1.5, 7.5, 2.0, 4.5, 0.03, "midwestHighPension"],
  ["RI", 4.0, 5.0, 6.0, 7.0, 7.0, 1.4, 7.0, 0.0, 9.0, 0.01, "northeastHighService"],
  ["SC", 2.0, 4.5, 6.0, 6.0, 5.0, 0.5, 4.5, 0.0, 0.0, 0.015, "southernService"],
  ["SD", 0.0, 0.0, 0.0, 4.5, 0.0, 1.2, 4.0, 1.0, 0.0, 0.02, "mountainWest"],
  ["TN", 0.0, 0.0, 0.0, 7.0, 6.5, 0.6, 4.5, 0.0, 0.0, 0.015, "sunbeltGrowth"],
  ["TX", 0.0, 0.0, 0.0, 6.5, 1.0, 1.7, 4.0, 5.5, 0.0, 0.07, "sunbeltGrowth"],
  ["UT", 4.5, 4.5, 4.5, 6.0, 4.5, 0.6, 5.0, 3.0, 0.0, 0.04, "mountainWest"],
  ["VT", 3.5, 6.5, 8.5, 6.0, 8.5, 1.8, 6.5, 0.0, 9.0, 0.01, "northeastHighService"],
  ["VA", 2.5, 4.5, 5.5, 5.5, 6.0, 0.8, 5.0, 0.0, 0.0, 0.015, "midwestBalanced"],
  ["WA", 0.0, 0.0, 0.0, 6.5, 1.0, 0.9, 8.0, 0.0, 12.0, 0.015, "coastalProgressive", [0, 0, 7]],
  ["WV", 2.5, 4.0, 5.0, 6.0, 6.5, 0.5, 5.5, 5.0, 0.0, 0.08, "resourceFrontier"],
  ["WI", 3.5, 5.5, 7.5, 5.0, 8.0, 1.6, 5.5, 0.0, 0.0, 0.015, "midwestBalanced"],
  ["WY", 0.0, 0.0, 0.0, 4.0, 0.0, 0.6, 3.5, 8.5, 0.0, 0.16, "resourceFrontier"],
  ["DC", 4.0, 7.5, 10.5, 6.0, 8.5, 0.6, 6.5, 0.0, 10.0, 0.005, "federalDistrict"],
];

export const US_STATE_TAX_PROFILES: Readonly<Record<string, UsStateTaxProfile>> =
  Object.fromEntries(
    RAW_STATE_PROFILES.map(
      ([
        stateId,
        incomeTaxLow,
        incomeTaxMiddle,
        incomeTaxHigh,
        salesTax,
        corp,
        propertyTax,
        exciseTax,
        severanceTax,
        estateTax,
        extractionGdpShare,
        mix,
        cgOverride,
      ]) => [
        stateId,
        {
          stateId,
          taxRates: {
            incomeTaxLow,
            incomeTaxMiddle,
            incomeTaxHigh,
            ...(cgOverride
              ? {
                  capitalGainsTaxLow: cgOverride[0],
                  capitalGainsTaxMiddle: cgOverride[1],
                  capitalGainsTaxHigh: cgOverride[2],
                }
              : {}),
            salesTax,
            domesticCorporateTax: corp,
            foreignCorporateTax: corp,
            propertyTax,
            exciseTax,
            severanceTax,
            estateTax,
          },
          extractionGdpShare,
          spendingShares: SPENDING_ARCHETYPES[mix],
        } satisfies UsStateTaxProfile,
      ]
    )
  );

/** Look up a US state profile by either bare postal code ("CA") or prefixed id ("US_CA"). */
export function getUsStateTaxProfile(stateId: string): UsStateTaxProfile | undefined {
  const normalized = stateId.trim().toUpperCase().replace(/^US_/, "");
  return US_STATE_TAX_PROFILES[normalized];
}

/**
 * Return a profiled US state budget for modern fiscal years (>= 2000), or null
 * for non-US countries and historical presets whose regional books are anchored
 * to legacy 1991 bridge totals.
 */
export function maybeBuildUsStateBudgetFromProfile(args: {
  countryId: string;
  stateId: string;
  fiscalYear: number;
  stateGdp: number;
  federalGrants: number;
  now: Date;
}): StateBudget | null {
  if (args.countryId !== "US" || args.fiscalYear < 2000) return null;
  const profile = getUsStateTaxProfile(args.stateId);
  if (!profile) return null;
  return buildUsStateBudgetFromProfile({
    stateId: args.stateId,
    countryId: args.countryId as StateBudget["countryId"],
    fiscalYear: args.fiscalYear,
    stateGdp: args.stateGdp,
    federalGrants: args.federalGrants,
    profile,
    now: args.now,
  });
}

/** Build a realistic seeded US state budget from its authored tax & spending profile. */
export function buildUsStateBudgetFromProfile(args: {
  stateId: string;
  countryId?: StateBudget["countryId"];
  fiscalYear: number;
  stateGdp: number;
  federalGrants: number;
  profile: UsStateTaxProfile;
  now: Date;
}): StateBudget {
  const { stateId, countryId, fiscalYear, stateGdp, federalGrants, profile, now } = args;
  const incomeTaxShares = incomeBaseShares(DEFAULT_INCOME_POPULATION);
  const taxBases = {
    taxableIncome: stateGdp * 0.35,
    taxableSales: stateGdp * 0.55,
    domesticCorporateProfits: stateGdp * 0.06,
    foreignCorporateProfits: stateGdp * 0.02,
    propertyValue: stateGdp * 3.0,
    excisableGoods: stateGdp * GDP_STATE_EXCISABLE_GOODS_FACTOR,
    extractionValue: stateGdp * profile.extractionGdpShare,
    estateValue: stateGdp * GDP_STATE_ESTATE_VALUE_FACTOR,
  };
  const aggregateIncome = aggregateIncomeTaxRate(profile.taxRates, incomeTaxShares);
  const taxRates: StateTaxRates = {
    ...initializeCapitalGainsTaxRates(
      initializeIncomeTaxRates({
        incomeTax: aggregateIncome,
        incomeTaxLow: profile.taxRates.incomeTaxLow,
        incomeTaxMiddle: profile.taxRates.incomeTaxMiddle,
        incomeTaxHigh: profile.taxRates.incomeTaxHigh,
        capitalGainsTaxLow: profile.taxRates.capitalGainsTaxLow,
        capitalGainsTaxMiddle: profile.taxRates.capitalGainsTaxMiddle,
        capitalGainsTaxHigh: profile.taxRates.capitalGainsTaxHigh,
      })
    ),
    salesTax: profile.taxRates.salesTax,
    domesticCorporateTax: profile.taxRates.domesticCorporateTax,
    foreignCorporateTax: profile.taxRates.foreignCorporateTax,
    propertyTax: profile.taxRates.propertyTax,
    exciseTax: profile.taxRates.exciseTax,
    severanceTax: profile.taxRates.severanceTax,
    estateTax: profile.taxRates.estateTax,
  };
  const revenue = computeStateRevenueFromBases({
    bases: taxBases,
    taxRates,
    incomeTaxShares,
    federalGrants,
    other: 0,
    resourceRoyalties: 0,
    stateGdp,
  });
  const byCategory: Record<string, number> = {};
  for (const [category, share] of Object.entries(profile.spendingShares)) {
    byCategory[category] = revenue.total * share;
  }
  return {
    _id: stateId,
    stateId,
    ...(countryId ? { countryId } : {}),
    fiscalYear,
    stateGdp,
    taxBases,
    revenue,
    taxRates,
    incomeTaxShares,
    incomeTaxBatchReceipt: null,
    spending: {
      byCategory,
      total: revenue.total,
    },
    balance: 0,
    surplus: 0,
    updatedAt: now,
  };
}
