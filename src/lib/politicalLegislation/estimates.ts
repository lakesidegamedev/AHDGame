import {
  incomeTierForTaxKey,
  incomeTaxRate,
  incomeBaseShares,
  DEFAULT_INCOME_POPULATION,
  type IncomeShares,
} from "@/lib/budget/rules/incomeTaxTiers";
import { capitalGainsTierForTaxKey } from "@/lib/budget/rules/capitalGainsTaxRates";
import {
  CAPITAL_GAINS_BRACKET_CARVE_OUT,
  isUniversalTaxKey,
  universalTaxProxyBase,
} from "@/lib/budget/rules/universalTaxes";
/**
 * Live fiscal-estimate payloads for new-generation legislation (spec §8).
 * One shared attachment used by the legislation-types API (propose modal),
 * the bill-detail surface, and the metrics dashboard.
 */

import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { FederalBudget, StateBudget, StateTaxBases } from "@/lib/db/types/budget";
import type { LegislationType } from "@/lib/db/types/legislation";
import { computeLawCost, type FiscalBase } from "./costEngine";
import { countryFiscalBase, regionFiscalBase } from "./fiscalBase";
import { isNewGenerationType } from "./project";
import type { LawCountryId } from "./types";
import { taxRateBoundsFromExistingOptions } from "@/lib/resetLegislation/rules/taxRate";

type EstimateDocument = Record<string, unknown> &
  Partial<Pick<LegislationType, "taxSlider" | "taxRateChange" | "policyOptions">>;

function indexedTaxRates<T extends { [K in keyof T]: number | undefined }>(
  rates: T | undefined
): Partial<Record<string, number>> | undefined {
  return rates;
}

export interface LawLevelEstimate {
  level: 0 | 1 | 2 | 3 | 4;
  cost: number;
  revenue: number;
  net: number;
}

export interface TaxSliderEstimate {
  minRate: number;
  maxRate: number;
  step: number;
  baselineRate: number;
  currentRate: number;
  waypoints: Array<{ rate: number; label: string }>;
  /** Annual revenue change per +1 rate point (tax base ÷ 100), local currency. */
  revenueDeltaPerPoint: number;
}

/** FederalTaxBases key per FederalTaxRates key (revenue = rate% × base). */
export const TAX_BASE_KEY: Record<string, keyof NonNullable<FederalBudget["taxBases"]>> = {
  incomeTax: "taxableIncome",
  incomeTaxLow: "taxableIncome",
  incomeTaxMiddle: "taxableIncome",
  incomeTaxHigh: "taxableIncome",
  capitalGainsTaxLow: "taxableIncome",
  capitalGainsTaxMiddle: "taxableIncome",
  capitalGainsTaxHigh: "taxableIncome",
  domesticCorporateTax: "domesticCorporateProfits",
  foreignCorporateTax: "foreignCorporateProfits",
  payrollTax: "wagesAndSalaries",
  tariffs: "importValue",
  salesTax: "taxableSales",
};

/** State-budget taxBases keys for regional tax sliders (ticket #1106). */
export const STATE_TAX_BASE_KEY: Record<string, keyof StateTaxBases> = {
  incomeTax: "taxableIncome",
  incomeTaxLow: "taxableIncome",
  incomeTaxMiddle: "taxableIncome",
  incomeTaxHigh: "taxableIncome",
  capitalGainsTaxLow: "taxableIncome",
  capitalGainsTaxMiddle: "taxableIncome",
  capitalGainsTaxHigh: "taxableIncome",
  domesticCorporateTax: "domesticCorporateProfits",
  foreignCorporateTax: "foreignCorporateProfits",
  salesTax: "taxableSales",
  propertyTax: "propertyValue",
  exciseTax: "excisableGoods",
  severanceTax: "extractionValue",
  estateTax: "estateValue",
};

/**
 * Annual revenue change per +1 rate point for one tax slider. Tiered income
 * taxes count their income-tier share of personal taxable income; tiered
 * capital-gains taxes count the tier's capital-gains carve-out slice of that
 * same base (the split the budget uses), so a Capital Gains Tax slider shows
 * real revenue rather than $0/yr.
 */
export function taxSliderRevenueDeltaPerPoint(
  taxType: string,
  taxBase: number,
  incomeShares?: IncomeShares
): number {
  if (!Number.isFinite(taxBase) || taxBase <= 0) return 0;
  const shares = incomeShares ?? incomeBaseShares(DEFAULT_INCOME_POPULATION);
  const gainsTier = capitalGainsTierForTaxKey(taxType);
  if (gainsTier) {
    return (taxBase * (shares[gainsTier] ?? 0) * CAPITAL_GAINS_BRACKET_CARVE_OUT[gainsTier]) / 100;
  }
  const incomeTier = incomeTierForTaxKey(taxType);
  if (incomeTier) return (taxBase * (shares[incomeTier] ?? 0)) / 100;
  return taxBase / 100;
}

import { POLITICAL_LEGISLATION_EXCLUDED_SCOPES as NEW_GENERATION_COUNTRIES } from "@/lib/politicalMetrics/pipelinePreset";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

/**
 * Attach `estimates` (program laws) / `taxSlider` (slider laws, with the live
 * current rate + per-point revenue delta) to every new-generation doc in the
 * list. Non-new-generation docs pass through untouched. `regionId` prices at
 * that region's scope (regional proposals); national rollup otherwise.
 */
export async function attachPoliticalLegislationEstimates(
  db: Db,
  docs: Array<EstimateDocument>,
  country: string | null | undefined,
  regionId: string | null | undefined,
  incomeBandIndexByCountry: Partial<Record<string, number>> | null,
  includeLegacyExactTaxes = false
): Promise<Array<Record<string, unknown>>> {
  const cc = (country ?? "us").toLowerCase();
  const hasTaxSlider = docs.some((d) => Boolean(d.taxSlider));
  if (!NEW_GENERATION_COUNTRIES.has(cc) && !includeLegacyExactTaxes && !hasTaxSlider) return docs;
  const countryId = cc.toUpperCase() as LawCountryId;
  const hasProgramV2 = docs.some((d) =>
    Boolean(d.policyOptions?.some((o) => o.costModelV2 !== undefined))
  );
  const hasLegacyExactTax =
    includeLegacyExactTaxes &&
    docs.some((doc) => {
      const type = doc;
      return !type.taxSlider && Boolean(type.taxRateChange) && Boolean(type.policyOptions?.length);
    });
  if (!hasTaxSlider && !hasProgramV2 && !hasLegacyExactTax) return docs;

  const base: FiscalBase | null = hasProgramV2
    ? regionId
      ? await regionFiscalBase(db, regionId)
      : await countryFiscalBase(db, countryId)
    : null;
  const bandIndex = incomeBandIndexByCountry?.[countryId] ?? null;
  const budget = await federalBudgetCollection(db).findOne(
    { _id: getNationalBudgetId(countryId) },
    { projection: { gdp: 1, taxRates: 1, taxBases: 1, incomeTaxShares: 1 } }
  );
  const hasStateSlider = docs.some((d) => {
    const lt = d;
    return Boolean(
      (lt.taxSlider && lt.taxSlider.scope === "state") ||
      (includeLegacyExactTaxes && lt.taxRateChange?.scope === "state")
    );
  });
  const regionKey = regionId?.trim() ? regionId.trim().toUpperCase() : null;
  const stateBudget =
    regionKey && hasStateSlider
      ? await stateBudgetsCollection(db).findOne(
          { _id: regionKey, countryId: countryId as StateBudget["countryId"] },
          { projection: { taxRates: 1, taxBases: 1, incomeTaxShares: 1 } }
        )
      : null;

  return docs.map((doc) => {
    const lt = doc;
    if (!isNewGenerationType(lt)) {
      if (!includeLegacyExactTaxes || !lt.taxRateChange || !lt.policyOptions?.length) return doc;
      let bounds;
      try {
        bounds = taxRateBoundsFromExistingOptions(lt.policyOptions);
      } catch {
        return doc;
      }
      if (lt.taxRateChange.scope === "state" && stateBudget == null) return doc;
      const useStateBudget = lt.taxRateChange.scope === "state" && stateBudget != null;
      const rates = useStateBudget ? stateBudget.taxRates : budget?.taxRates;
      const tier = incomeTierForTaxKey(lt.taxRateChange.taxType);
      const currentRate =
        tier && rates
          ? incomeTaxRate(rates, tier)
          : indexedTaxRates(rates)?.[lt.taxRateChange.taxType];
      if (typeof currentRate !== "number" || !Number.isFinite(currentRate)) return doc;
      const stateBaseKey = STATE_TAX_BASE_KEY[lt.taxRateChange.taxType];
      const federalBaseKey = TAX_BASE_KEY[lt.taxRateChange.taxType];
      const taxBase = useStateBudget
        ? stateBaseKey
          ? (stateBudget.taxBases?.[stateBaseKey] ?? 0)
          : 0
        : federalBaseKey
          ? (budget?.taxBases?.[federalBaseKey] ?? 0)
          : isUniversalTaxKey(lt.taxRateChange.taxType)
            ? universalTaxProxyBase(
                lt.taxRateChange.taxType,
                budget?.gdp ?? base?.gdp ?? 0,
                countryId,
                currentRate
              )
            : 0;
      const estimate: TaxSliderEstimate = {
        minRate: bounds.min,
        maxRate: bounds.max,
        step: bounds.step,
        baselineRate: currentRate,
        currentRate,
        waypoints: lt.policyOptions
          .filter((option): option is typeof option & { rate: number } =>
            Number.isFinite(option.rate)
          )
          .map((option) => ({ rate: option.rate, label: option.name })),
        revenueDeltaPerPoint: taxSliderRevenueDeltaPerPoint(
          (lt.taxSlider ?? lt.taxRateChange)!.taxType,
          taxBase,
          useStateBudget ? stateBudget?.incomeTaxShares : budget?.incomeTaxShares
        ),
      };
      return { ...doc, taxSliderEstimate: estimate };
    }

    if (lt.taxSlider) {
      const useStateBudget = lt.taxSlider.scope === "state" && stateBudget != null;
      const rates = useStateBudget ? stateBudget.taxRates : budget?.taxRates;
      const tier = incomeTierForTaxKey(lt.taxSlider.taxType);
      const currentRate =
        tier && rates
          ? incomeTaxRate(rates, tier)
          : (indexedTaxRates(rates)?.[lt.taxSlider.taxType] ?? lt.taxSlider.baselineRate);
      const stateBaseKey = STATE_TAX_BASE_KEY[lt.taxSlider.taxType];
      const federalBaseKey = TAX_BASE_KEY[lt.taxSlider.taxType];
      const taxBase = useStateBudget
        ? stateBaseKey
          ? (stateBudget.taxBases?.[stateBaseKey] ?? 0)
          : 0
        : federalBaseKey
          ? (budget?.taxBases?.[federalBaseKey] ?? 0)
          : isUniversalTaxKey(lt.taxSlider.taxType)
            ? universalTaxProxyBase(
                lt.taxSlider.taxType,
                budget?.gdp ?? base?.gdp ?? 0,
                countryId,
                currentRate
              )
            : 0;
      const estimate: TaxSliderEstimate = {
        minRate: lt.taxSlider.minRate,
        maxRate: lt.taxSlider.maxRate,
        step: lt.taxSlider.step,
        baselineRate: lt.taxSlider.baselineRate,
        currentRate,
        waypoints: lt.taxSlider.waypoints,
        revenueDeltaPerPoint: taxSliderRevenueDeltaPerPoint(
          (lt.taxSlider ?? lt.taxRateChange)!.taxType,
          taxBase,
          useStateBudget ? stateBudget?.incomeTaxShares : budget?.incomeTaxShares
        ),
      };
      return { ...doc, taxSliderEstimate: estimate };
    }

    const estimates: LawLevelEstimate[] = (lt.policyOptions ?? []).map((option, index) => {
      const fiscal = computeLawCost(
        { name: "", description: "", ...(option.costModelV2 ?? {}) },
        base!,
        countryId,
        bandIndex
      );
      return {
        level: index as LawLevelEstimate["level"],
        cost: fiscal.cost,
        revenue: fiscal.revenue,
        net: fiscal.net,
      };
    });
    // GDP at the priced scope, so the propose modal can annotate costs as %GDP.
    return { ...doc, estimates, estimatesGdp: base!.gdp };
  });
}
