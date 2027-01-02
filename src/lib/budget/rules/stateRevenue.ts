import type { IncomeShares } from "./incomeTaxTiers";
import {
  clampViceExciseBaseMult,
  ordinaryIncomeTaxRevenue,
  tieredCapitalGainsTaxRevenue,
} from "./universalTaxes";
import type { StateRevenue, StateTaxBases, StateTaxRates } from "@/lib/db/types/budget";

export const GDP_STATE_EXCISABLE_GOODS_FACTOR = 0.08;
export const GDP_STATE_EXTRACTION_VALUE_FACTOR = 0.025;
export const GDP_STATE_ESTATE_VALUE_FACTOR = 0.018;

function safeNonNeg(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function safeFinite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export interface ComputeStateRevenueInput {
  bases: StateTaxBases;
  taxRates: StateTaxRates;
  incomeTaxShares?: IncomeShares;
  federalGrants: number;
  other?: number;
  resourceRoyalties?: number;
  /** Optional state GDP (local currency, full units) used when optional bases are absent. */
  stateGdp?: number;
  /** Optional multiplier on the legal excisable goods base from vice/substance laws. */
  viceExciseBaseMult?: number;
}

/**
 * Pure, synchronous state-revenue calculation from stored tax bases and rates.
 * Breaks realized capital gains out separately from ordinary income tax and
 * computes excise, severance, and estate receipts so every visible line sums
 * identically to `total`.
 */
export function computeStateRevenueFromBases(input: ComputeStateRevenueInput): StateRevenue {
  const { bases, taxRates, incomeTaxShares } = input;
  const gdp = safeNonNeg(input.stateGdp);

  const incomeTax = ordinaryIncomeTaxRevenue(bases.taxableIncome, taxRates, incomeTaxShares);
  const capitalGainsTax = tieredCapitalGainsTaxRevenue(
    bases.taxableIncome,
    taxRates,
    incomeTaxShares
  );
  const salesTax = safeNonNeg(bases.taxableSales) * (safeNonNeg(taxRates.salesTax) / 100);
  const domesticCorporateTax =
    safeNonNeg(bases.domesticCorporateProfits) * (safeNonNeg(taxRates.domesticCorporateTax) / 100);
  const foreignCorporateTax =
    safeNonNeg(bases.foreignCorporateProfits) * (safeNonNeg(taxRates.foreignCorporateTax) / 100);
  const propertyTax = safeNonNeg(bases.propertyValue) * (safeNonNeg(taxRates.propertyTax) / 100);

  const viceMult = clampViceExciseBaseMult(input.viceExciseBaseMult);
  const rawExcisableGoodsBase =
    bases.excisableGoods !== undefined
      ? safeNonNeg(bases.excisableGoods)
      : gdp * GDP_STATE_EXCISABLE_GOODS_FACTOR;
  const excisableGoodsBase =
    viceMult === 1 ? rawExcisableGoodsBase : rawExcisableGoodsBase * viceMult;
  const extractionValueBase =
    bases.extractionValue !== undefined
      ? safeNonNeg(bases.extractionValue)
      : gdp * GDP_STATE_EXTRACTION_VALUE_FACTOR;
  const estateValueBase =
    bases.estateValue !== undefined
      ? safeNonNeg(bases.estateValue)
      : gdp * GDP_STATE_ESTATE_VALUE_FACTOR;

  const exciseTax = excisableGoodsBase * (safeNonNeg(taxRates.exciseTax) / 100);
  const severanceTax = extractionValueBase * (safeNonNeg(taxRates.severanceTax) / 100);
  const estateTax = estateValueBase * (safeNonNeg(taxRates.estateTax) / 100);

  // DE Gewerbesteuer: Hebesatz x 0.035 (Steuermesszahl) x domestic corporate base.
  const tradeTax =
    safeNonNeg(bases.domesticCorporateProfits) * 0.035 * (safeNonNeg(taxRates.tradeTax) / 100);

  const federalGrants = safeFinite(input.federalGrants);
  const other = safeFinite(input.other);
  const resourceRoyalties = safeNonNeg(input.resourceRoyalties);

  const total =
    incomeTax +
    capitalGainsTax +
    salesTax +
    domesticCorporateTax +
    foreignCorporateTax +
    propertyTax +
    exciseTax +
    severanceTax +
    estateTax +
    tradeTax +
    federalGrants +
    other +
    resourceRoyalties;

  return {
    incomeTax,
    capitalGainsTax,
    salesTax,
    domesticCorporateTax,
    foreignCorporateTax,
    propertyTax,
    exciseTax,
    severanceTax,
    estateTax,
    tradeTax,
    federalGrants,
    other,
    resourceRoyalties,
    total,
  };
}
