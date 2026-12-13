import type { OperatingSectorType } from "@/lib/constants/corporationsTables";
import {
  CARBON_REVENUE_ASSESSMENT_SHARE,
  sectorCarbonIntensity,
  type CarbonIntensityAssessment,
} from "./carbonIntensity";
import { effectiveCorporateExciseRatePct, type UniversalTaxKey } from "./universalTaxes";

/**
 * Country-level universal tax rates relevant to operating corporations, private
 * banks, and securities trades. Missing or zero rates evaluate to zero tax.
 */
export interface CorporateUniversalTaxRates {
  exciseDuty: number;
  carbonTax: number;
  resourceWindfallTax: number;
  digitalServicesTax: number;
  stampDuty: number;
  bankLevy: number;
}

export const ZERO_CORPORATE_UNIVERSAL_TAX_RATES: CorporateUniversalTaxRates = {
  exciseDuty: 0,
  carbonTax: 0,
  resourceWindfallTax: 0,
  digitalServicesTax: 0,
  stampDuty: 0,
  bankLevy: 0,
};

/**
 * Fraction of sector revenue subject to excise duties (fuel, alcohol, tobacco,
 * freight fuel, and excisable manufactured goods). Exempt sectors return 0.
 */
const EXCISE_TURNOVER_SHARE: Partial<Record<OperatingSectorType, number>> = {
  energy: 0.2,
  retail: 0.15,
  logistics: 0.15,
  agriculture: 0.1,
  manufacturing: 0.08,
};

export function sectorExciseTurnoverShare(sectorType: OperatingSectorType): number {
  return EXCISE_TURNOVER_SHARE[sectorType] ?? 0;
}

/**
 * Fraction of sector revenue classified as digital / platform turnover for the
 * Digital Services Tax, responsive to the sector's active production method.
 */
export function sectorDigitalTurnoverShare(
  sectorType: OperatingSectorType,
  methodId?: string | null
): number {
  const key = methodId?.trim() || "standard";
  if (sectorType === "technology") {
    if (key === "hardware") return 0.35;
    if (key === "software" || key === "ai_platforms" || key === "agentic_services") {
      return 1.0;
    }
    return 0.65;
  }
  if (sectorType === "telecommunications") {
    if (key === "cloud") return 1.0;
    if (key === "wireline") return 0.3;
    return 0.5;
  }
  if (sectorType === "media") {
    if (key === "streaming_media" || key === "digital_first" || key === "personalised_media") {
      return 1.0;
    }
    if (key === "legacy_broadcast") return 0.2;
    return 0.55;
  }
  if (sectorType === "retail") {
    if (key === "ecommerce" || key === "ecommerce_fulfillment" || key === "agentic_storefronts") {
      return 0.4;
    }
    return 0;
  }
  return 0;
}

/** Share of financial-sector revenue representing taxable securities / brokerage turnover. */
export const FINANCIAL_STAMP_TURNOVER_SHARE = 0.75;

/**
 * Balance-sheet liabilities multiple relative to annual financial-sector revenue
 * for non-chartered financial sector operations. Because annual revenue is
 * `hourlyRevenue * TURNS_PER_YEAR` and per-turn levy divides by `TURNS_PER_YEAR`,
 * the per-turn base slice is simply `hourlyRevenue * 4.0`.
 */
export const FINANCIAL_BANK_LEVY_ASSET_MULTIPLE = 4.0;

export interface SectorUniversalTaxItem {
  taxType: UniversalTaxKey;
  ratePct: number;
  /** Real economy slice covered by this sector (for GDP-proxy netting). */
  coveredBaseAnchor: number;
  /** Actual method-adjusted base taxed on this sector. */
  taxableBaseAnchor: number;
  /** Per-turn tax deducted in anchor units. */
  taxAnchor: number;
}

export interface SectorUniversalTaxAssessment {
  totalTaxAnchor: number;
  exciseTaxAnchor: number;
  carbonTaxAnchor: number;
  resourceWindfallTaxAnchor: number;
  digitalServicesTaxAnchor: number;
  stampDutyTaxAnchor: number;
  bankLevyTaxAnchor: number;
  carbonIntensity: CarbonIntensityAssessment;
  items: SectorUniversalTaxItem[];
}

export function hasAnyCorporateUniversalTax(
  rates: CorporateUniversalTaxRates | undefined
): boolean {
  if (!rates) return false;
  return (
    rates.exciseDuty > 0 ||
    rates.carbonTax > 0 ||
    rates.resourceWindfallTax > 0 ||
    rates.digitalServicesTax > 0 ||
    rates.stampDuty > 0 ||
    rates.bankLevy > 0
  );
}

/**
 * Compute per-turn universal corporate taxes for one operating sector.
 *
 * State-owned enterprises are exempt (their full operating surplus already remits
 * to the national treasury via the SOE sweep, preventing double-charging).
 * Profit-based windfall taxes (`resourceWindfallTax`) only charge positive taxable
 * profit after loss-offset scaling; revenue/activity levies charge operating
 * revenue scaled by sector eligibility and active production method.
 */
export function assessSectorUniversalTaxes(input: {
  countryId: string;
  sectorType: OperatingSectorType;
  methodId?: string | null;
  hourlyRevenueAnchor: number;
  sectorTaxableProfitAnchor: number;
  isStateOwned: boolean;
  rates: CorporateUniversalTaxRates | undefined;
}): SectorUniversalTaxAssessment {
  const carbonIntensity = sectorCarbonIntensity(input.sectorType, input.methodId);
  const empty: SectorUniversalTaxAssessment = {
    totalTaxAnchor: 0,
    exciseTaxAnchor: 0,
    carbonTaxAnchor: 0,
    resourceWindfallTaxAnchor: 0,
    digitalServicesTaxAnchor: 0,
    stampDutyTaxAnchor: 0,
    bankLevyTaxAnchor: 0,
    carbonIntensity,
    items: [],
  };

  if (input.isStateOwned || !hasAnyCorporateUniversalTax(input.rates)) {
    return empty;
  }

  const rates = input.rates!;
  const rev =
    Number.isFinite(input.hourlyRevenueAnchor) && input.hourlyRevenueAnchor > 0
      ? input.hourlyRevenueAnchor
      : 0;
  const profit =
    Number.isFinite(input.sectorTaxableProfitAnchor) && input.sectorTaxableProfitAnchor > 0
      ? input.sectorTaxableProfitAnchor
      : 0;

  const items: SectorUniversalTaxItem[] = [];

  // 1. Excise Tax
  let exciseTaxAnchor = 0;
  const exciseRate = effectiveCorporateExciseRatePct(input.countryId, rates.exciseDuty);
  const exciseShare = sectorExciseTurnoverShare(input.sectorType);
  if (exciseRate > 0 && exciseShare > 0 && rev > 0) {
    const base = rev * exciseShare;
    exciseTaxAnchor = base * (exciseRate / 100);
    items.push({
      taxType: "exciseDuty",
      ratePct: exciseRate,
      coveredBaseAnchor: base,
      taxableBaseAnchor: base,
      taxAnchor: exciseTaxAnchor,
    });
  }

  // 2. Production-Method-Aware Carbon Tax
  // Note: even when factor === 0 (e.g., Solar/Wind/Hydro/Nuclear energy), a sector
  // with baselineFactor > 0 still records `coveredBaseAnchor` so decarbonizing real
  // energy plants genuinely reduces national Carbon Tax receipts rather than shifting
  // the displaced base back onto the fake background economy.
  let carbonTaxAnchor = 0;
  if (
    rates.carbonTax > 0 &&
    rev > 0 &&
    (carbonIntensity.baselineFactor > 0 || carbonIntensity.factor > 0)
  ) {
    const coveredBaseAnchor =
      rev * CARBON_REVENUE_ASSESSMENT_SHARE * carbonIntensity.baselineFactor;
    const taxableBaseAnchor = rev * CARBON_REVENUE_ASSESSMENT_SHARE * carbonIntensity.factor;
    carbonTaxAnchor = taxableBaseAnchor * (rates.carbonTax / 100);
    items.push({
      taxType: "carbonTax",
      ratePct: rates.carbonTax,
      coveredBaseAnchor,
      taxableBaseAnchor,
      taxAnchor: carbonTaxAnchor,
    });
  }

  // 3. Resource & Windfall Profits Tax (extraction & energy positive profits only)
  let resourceWindfallTaxAnchor = 0;
  if (
    rates.resourceWindfallTax > 0 &&
    profit > 0 &&
    (input.sectorType === "extraction" || input.sectorType === "energy")
  ) {
    resourceWindfallTaxAnchor = profit * (rates.resourceWindfallTax / 100);
    items.push({
      taxType: "resourceWindfallTax",
      ratePct: rates.resourceWindfallTax,
      coveredBaseAnchor: profit,
      taxableBaseAnchor: profit,
      taxAnchor: resourceWindfallTaxAnchor,
    });
  }

  // 4. Digital Services Tax (method-aware digital turnover)
  let digitalServicesTaxAnchor = 0;
  const digitalShare = sectorDigitalTurnoverShare(input.sectorType, input.methodId);
  if (rates.digitalServicesTax > 0 && digitalShare > 0 && rev > 0) {
    const base = rev * digitalShare;
    digitalServicesTaxAnchor = base * (rates.digitalServicesTax / 100);
    items.push({
      taxType: "digitalServicesTax",
      ratePct: rates.digitalServicesTax,
      coveredBaseAnchor: base,
      taxableBaseAnchor: base,
      taxAnchor: digitalServicesTaxAnchor,
    });
  }

  // 5. Financial Transaction / Stamp Duty (financial sector turnover)
  let stampDutyTaxAnchor = 0;
  if (rates.stampDuty > 0 && input.sectorType === "financial" && rev > 0) {
    const base = rev * FINANCIAL_STAMP_TURNOVER_SHARE;
    stampDutyTaxAnchor = base * (rates.stampDuty / 100);
    items.push({
      taxType: "stampDuty",
      ratePct: rates.stampDuty,
      coveredBaseAnchor: base,
      taxableBaseAnchor: base,
      taxAnchor: stampDutyTaxAnchor,
    });
  }

  // 6. Bank & Financial Sector Levy (financial sector operating balance-sheet proxy)
  let bankLevyTaxAnchor = 0;
  if (rates.bankLevy > 0 && input.sectorType === "financial" && rev > 0) {
    const base = rev * FINANCIAL_BANK_LEVY_ASSET_MULTIPLE;
    bankLevyTaxAnchor = base * (rates.bankLevy / 100);
    items.push({
      taxType: "bankLevy",
      ratePct: rates.bankLevy,
      coveredBaseAnchor: base,
      taxableBaseAnchor: base,
      taxAnchor: bankLevyTaxAnchor,
    });
  }

  const totalTaxAnchor =
    exciseTaxAnchor +
    carbonTaxAnchor +
    resourceWindfallTaxAnchor +
    digitalServicesTaxAnchor +
    stampDutyTaxAnchor +
    bankLevyTaxAnchor;

  return {
    totalTaxAnchor,
    exciseTaxAnchor,
    carbonTaxAnchor,
    resourceWindfallTaxAnchor,
    digitalServicesTaxAnchor,
    stampDutyTaxAnchor,
    bankLevyTaxAnchor,
    carbonIntensity,
    items,
  };
}

/**
 * Per-turn Bank Levy on an active chartered private bank's deposit & interbank
 * liabilities. Capped at 25% of liquid bank cash per turn so an already stressed
 * bank is never driven into negative cash by the levy alone.
 */
export function assessCharteredBankLevy(input: {
  totalLiabilitiesLocal: number;
  bankCashLocal: number;
  bankLevyRatePct: number;
  turnsPerYear: number;
}): { levyLocal: number; coveredBasePerTurnLocal: number; annualBaseLocal: number } {
  const rate = Number.isFinite(input.bankLevyRatePct) ? Math.max(0, input.bankLevyRatePct) : 0;
  const annualBaseLocal =
    Number.isFinite(input.totalLiabilitiesLocal) && input.totalLiabilitiesLocal > 0
      ? input.totalLiabilitiesLocal
      : 0;
  const cash =
    Number.isFinite(input.bankCashLocal) && input.bankCashLocal > 0 ? input.bankCashLocal : 0;
  const turns = Math.max(1, input.turnsPerYear);
  if (rate <= 0 || annualBaseLocal <= 0) {
    return { levyLocal: 0, coveredBasePerTurnLocal: 0, annualBaseLocal: 0 };
  }
  const rawPerTurn = (annualBaseLocal * (rate / 100)) / turns;
  const levyLocal = Math.min(rawPerTurn, cash * 0.25);
  return {
    levyLocal,
    coveredBasePerTurnLocal: annualBaseLocal / turns,
    annualBaseLocal,
  };
}

/**
 * Stamp Duty / Financial Transaction Tax assessed on a single securities trade.
 */
export function assessStockTradeStampDuty(input: {
  grossTradeValueLocal: number;
  stampDutyRatePct: number;
}): number {
  const value =
    Number.isFinite(input.grossTradeValueLocal) && input.grossTradeValueLocal > 0
      ? input.grossTradeValueLocal
      : 0;
  const rate =
    Number.isFinite(input.stampDutyRatePct) && input.stampDutyRatePct > 0
      ? input.stampDutyRatePct
      : 0;
  return value * (rate / 100);
}
