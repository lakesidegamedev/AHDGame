import type { AnyBulkWriteOperation } from "mongodb";
import type { FederalBudget } from "@/lib/db/types";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import {
  type CorporateUniversalTaxRates,
  type SectorUniversalTaxAssessment,
} from "@/lib/budget/rules/corporateUniversalTaxes";
import type {
  UniversalTaxKey,
  UniversalTaxReceiptBucket,
  UniversalTaxReceiptsLocal,
} from "@/lib/budget/rules/universalTaxes";

export interface CountryUniversalTaxBucketAnchor {
  receiptsAnchor: number;
  coveredBaseAnchor: number;
  taxableBaseAnchor: number;
  payerCount: number;
}

export type UniversalTaxAccumulatorByCountry = Map<
  string,
  Partial<Record<UniversalTaxKey, CountryUniversalTaxBucketAnchor>>
>;

export function optionalUniversalTaxRatesField(
  enabled: boolean,
  federalBudgets: readonly Pick<FederalBudget, "countryId" | "taxRates">[]
): { universalTaxRatesByCountry?: Map<string, CorporateUniversalTaxRates> } {
  if (!enabled) return {};
  const rates = buildUniversalTaxRatesByCountry(federalBudgets);
  return rates.size > 0 ? { universalTaxRatesByCountry: rates } : {};
}

/**
 * Build per-country universal corporate tax rate lookup map from projected
 * federal budget documents. Countries with all-zero rates are omitted so hot
 * loops skip zero-rate jurisdictions in O(1).
 */
export function buildUniversalTaxRatesByCountry(
  federalBudgets: readonly Pick<FederalBudget, "countryId" | "taxRates">[]
): Map<string, CorporateUniversalTaxRates> {
  const byCountry = new Map<string, CorporateUniversalTaxRates>();
  for (const budget of federalBudgets) {
    const cid = budget.countryId;
    if (!cid || !budget.taxRates) continue;
    const rates: CorporateUniversalTaxRates = {
      exciseDuty: typeof budget.taxRates.exciseDuty === "number" ? budget.taxRates.exciseDuty : 0,
      carbonTax: typeof budget.taxRates.carbonTax === "number" ? budget.taxRates.carbonTax : 0,
      resourceWindfallTax:
        typeof budget.taxRates.resourceWindfallTax === "number"
          ? budget.taxRates.resourceWindfallTax
          : 0,
      digitalServicesTax:
        typeof budget.taxRates.digitalServicesTax === "number"
          ? budget.taxRates.digitalServicesTax
          : 0,
      stampDuty: typeof budget.taxRates.stampDuty === "number" ? budget.taxRates.stampDuty : 0,
      bankLevy: typeof budget.taxRates.bankLevy === "number" ? budget.taxRates.bankLevy : 0,
    };
    if (
      rates.exciseDuty > 0 ||
      rates.carbonTax > 0 ||
      rates.resourceWindfallTax > 0 ||
      rates.digitalServicesTax > 0 ||
      rates.stampDuty > 0 ||
      rates.bankLevy > 0
    ) {
      byCountry.set(cid, rates);
    }
  }
  return byCountry;
}

/**
 * Accumulate one sector's post-carryforward universal tax items into the
 * country-level anchor totals for single-pass persistence onto `federalBudget`.
 */
export function accumulateSectorUniversalTaxes(
  accumulator: UniversalTaxAccumulatorByCountry,
  countryId: string,
  assessment: SectorUniversalTaxAssessment,
  profitCarryScale: number
): void {
  if (assessment.items.length === 0) return;
  let countryMap = accumulator.get(countryId);
  if (!countryMap) {
    countryMap = {};
    accumulator.set(countryId, countryMap);
  }
  for (const item of assessment.items) {
    // Profit-based windfall taxes scale with tax-loss carryforward; indirect
    // activity levies (excise, carbon, digital, stamp, bank levy) stay unscaled.
    const scale = item.taxType === "resourceWindfallTax" ? profitCarryScale : 1;
    const taxAnchor = item.taxAnchor * scale;
    const taxableBaseAnchor = item.taxableBaseAnchor * scale;
    const coveredBaseAnchor = item.coveredBaseAnchor * scale;
    if (coveredBaseAnchor <= 0 && taxAnchor <= 0) continue;
    const prev = countryMap[item.taxType] ?? {
      receiptsAnchor: 0,
      coveredBaseAnchor: 0,
      taxableBaseAnchor: 0,
      payerCount: 0,
    };
    prev.receiptsAnchor += taxAnchor;
    prev.coveredBaseAnchor += coveredBaseAnchor;
    prev.taxableBaseAnchor += taxableBaseAnchor;
    prev.payerCount += 1;
    countryMap[item.taxType] = prev;
  }
}

/**
 * Convert one country's anchor-unit universal corporate tax buckets into
 * country-local currency matching `federalBudget.gdp` and `federalBudget.revenue`.
 */
export function convertCountryUniversalReceiptsToLocal(
  countryId: string,
  buckets: Partial<Record<UniversalTaxKey, CountryUniversalTaxBucketAnchor>> | undefined,
  exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>
): UniversalTaxReceiptsLocal {
  if (!buckets) return {};
  const code = COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP];
  const rawRate = code ? exchangeRatesByCurrency.get(code as CurrencyCode) : undefined;
  const fxRate =
    typeof rawRate === "number" && Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;

  const out: UniversalTaxReceiptsLocal = {};
  for (const [taxKey, bucket] of Object.entries(buckets) as [
    UniversalTaxKey,
    CountryUniversalTaxBucketAnchor | undefined,
  ][]) {
    if (!bucket) continue;
    const localBucket: UniversalTaxReceiptBucket = {
      receiptsLocal: bucket.receiptsAnchor * fxRate,
      coveredBaseLocal: bucket.coveredBaseAnchor * fxRate,
      taxableBaseLocal: bucket.taxableBaseAnchor * fxRate,
      payerCount: bucket.payerCount,
    };
    out[taxKey] = localBucket;
  }
  return out;
}

/**
 * Build bulkWrite operations to persist `universalTaxReceiptsLocal` for any
 * country that had universal tax rates active (or needs stale receipts cleared
 * when a rate returned to zero) without duplicating countries already updated
 * inside `updateCorporateTaxBases`.
 */
export function buildUniversalTaxReceiptBulkOps(args: {
  federalBudgets: readonly Pick<FederalBudget, "_id" | "countryId" | "taxRates">[];
  accumulator: UniversalTaxAccumulatorByCountry | undefined;
  exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  alreadyUpdatedBudgetIds: ReadonlySet<string>;
}): AnyBulkWriteOperation<FederalBudget>[] {
  const { federalBudgets, accumulator, exchangeRatesByCurrency, alreadyUpdatedBudgetIds } = args;
  if (!accumulator || accumulator.size === 0) return [];
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  for (const budget of federalBudgets) {
    if (!budget.countryId) continue;
    if (alreadyUpdatedBudgetIds.has(String(budget._id))) continue;
    const buckets = accumulator.get(budget.countryId);
    if (!buckets) continue;
    const localReceipts = convertCountryUniversalReceiptsToLocal(
      budget.countryId,
      buckets,
      exchangeRatesByCurrency
    );
    ops.push({
      updateOne: {
        filter: { _id: budget._id },
        update: { $set: { universalTaxReceiptsLocal: localReceipts } },
      },
    });
  }
  return ops;
}
