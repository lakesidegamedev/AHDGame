import {
  DEFAULT_INCOME_POPULATION,
  incomeBaseShares,
  type IncomeShares,
  type IncomeTaxRates,
} from "./incomeTaxTiers";
import { capitalGainsTaxRate, type CapitalGainsTaxRates } from "./capitalGainsTaxRates";

/**
 * Universal national revenue levers available to all 35 nations alongside core
 * personal income, corporate, payroll, sales/VAT, and tariff taxes.
 */
export const UNIVERSAL_TAX_KEYS = [
  "exciseDuty",
  "carbonTax",
  "resourceWindfallTax",
  "digitalServicesTax",
  "stampDuty",
  "bankLevy",
  "estateTax",
  "wealthTax",
] as const;

export type UniversalTaxKey = (typeof UNIVERSAL_TAX_KEYS)[number];

/**
 * Per-country snapshot of real-economy universal tax collections written by the
 * corporation, banking, and stock-trade passes (single-turn local currency).
 * `calculateFederalRevenue` annualizes these by `TURNS_PER_YEAR` and nets
 * `coveredBaseLocal` out of the GDP background proxy base so real economy and
 * background economy combine with zero double-counting.
 */
export interface UniversalTaxReceiptBucket {
  /** Single-turn real receipts collected in country-local currency. */
  receiptsLocal: number;
  /**
   * Single-turn real base covered by active players/corps/banks (local currency),
   * netted out of the GDP background proxy base before applying the background rate.
   * For Carbon Tax this is the sector's baseline-emitting slice, so switching a
   * real power plant from fossil to solar reduces national carbon tax revenue.
   */
  coveredBaseLocal: number;
  /** Single-turn method-adjusted taxable base actually taxed (local currency). */
  taxableBaseLocal: number;
  /** Number of active paying entities (sectors, banks, or investors) contributing. */
  payerCount?: number;
}

export type UniversalTaxReceiptsKey = UniversalTaxKey | "capitalGainsTax";

export type UniversalTaxReceiptsLocal = Partial<
  Record<UniversalTaxReceiptsKey, UniversalTaxReceiptBucket>
>;

/**
 * Budget-neutral carve-out shares of personal `taxableIncome` attributable to
 * realized household capital gains by income bracket.
 *
 * Because each bracket is split `(1 - share)` ordinary income + `share` capital
 * gains, whenever `capitalGainsTaxLow === incomeTaxLow`, `Middle === Middle`,
 * and `High === High`, `ordinaryIncomeTax + capitalGainsTax` equals the legacy
 * uncarved `incomeTaxRevenue(...)` to the exact cent (zero day-1 drift on all
 * 35 seeded budgets), while changing any Capital Gains slider moves real
 * national revenue against a realistic ~4% of GDP top-skewed base.
 */
export const CAPITAL_GAINS_BRACKET_CARVE_OUT = {
  low: 0.02,
  middle: 0.08,
  high: 0.2,
} as const;

export interface PersonalIncomeBaseSplit {
  ordinaryLow: number;
  ordinaryMiddle: number;
  ordinaryHigh: number;
  capitalGainsLow: number;
  capitalGainsMiddle: number;
  capitalGainsHigh: number;
  totalOrdinaryBase: number;
  totalCapitalGainsBase: number;
}

export function splitPersonalTaxBases(
  taxableIncome: number,
  incomeShares?: IncomeShares
): PersonalIncomeBaseSplit {
  const safeBase = Number.isFinite(taxableIncome) && taxableIncome > 0 ? taxableIncome : 0;
  const shares = incomeShares ?? incomeBaseShares(DEFAULT_INCOME_POPULATION);
  const lowTotal = safeBase * shares.low;
  const midTotal = safeBase * shares.middle;
  const highTotal = safeBase * shares.high;

  const capitalGainsLow = lowTotal * CAPITAL_GAINS_BRACKET_CARVE_OUT.low;
  const capitalGainsMiddle = midTotal * CAPITAL_GAINS_BRACKET_CARVE_OUT.middle;
  const capitalGainsHigh = highTotal * CAPITAL_GAINS_BRACKET_CARVE_OUT.high;

  const ordinaryLow = lowTotal - capitalGainsLow;
  const ordinaryMiddle = midTotal - capitalGainsMiddle;
  const ordinaryHigh = highTotal - capitalGainsHigh;

  return {
    ordinaryLow,
    ordinaryMiddle,
    ordinaryHigh,
    capitalGainsLow,
    capitalGainsMiddle,
    capitalGainsHigh,
    totalOrdinaryBase: ordinaryLow + ordinaryMiddle + ordinaryHigh,
    totalCapitalGainsBase: capitalGainsLow + capitalGainsMiddle + capitalGainsHigh,
  };
}

export function ordinaryIncomeTaxRevenue(
  taxableIncome: number,
  rates: IncomeTaxRates,
  incomeShares?: IncomeShares
): number {
  const split = splitPersonalTaxBases(taxableIncome, incomeShares);
  const lowRate = rates.incomeTaxLow ?? rates.incomeTax ?? 0;
  const midRate = rates.incomeTaxMiddle ?? rates.incomeTax ?? 0;
  const highRate = rates.incomeTaxHigh ?? rates.incomeTax ?? 0;
  return (
    split.ordinaryLow * (lowRate / 100) +
    split.ordinaryMiddle * (midRate / 100) +
    split.ordinaryHigh * (highRate / 100)
  );
}

export function tieredCapitalGainsTaxRevenue(
  taxableIncome: number,
  rates: CapitalGainsTaxRates,
  incomeShares?: IncomeShares
): number {
  const split = splitPersonalTaxBases(taxableIncome, incomeShares);
  const lowRate = capitalGainsTaxRate(rates, "low");
  const midRate = capitalGainsTaxRate(rates, "middle");
  const highRate = capitalGainsTaxRate(rates, "high");
  return (
    split.capitalGainsLow * (lowRate / 100) +
    split.capitalGainsMiddle * (midRate / 100) +
    split.capitalGainsHigh * (highRate / 100)
  );
}

/**
 * Effective average capital gains rate across the 3 brackets, weighted by each
 * bracket's share of realized capital gains.
 */
export function effectiveCapitalGainsRatePct(
  taxableIncome: number,
  rates: CapitalGainsTaxRates,
  incomeShares?: IncomeShares
): number {
  const split = splitPersonalTaxBases(taxableIncome, incomeShares);
  if (split.totalCapitalGainsBase <= 0) return 0;
  return (
    (tieredCapitalGainsTaxRevenue(taxableIncome, rates, incomeShares) /
      split.totalCapitalGainsBase) *
    100
  );
}

const LEGACY_EXCISE_MULTIPLIER_COUNTRIES: Readonly<Record<string, true>> = {
  IE: true,
};

/**
 * Ireland's seeded `exciseDuty` uses a multiplier scale (100 = 1.5%-of-GDP baseline)
 * rather than a direct 0-30% excise percentage rate. Detect that legacy framing
 * cleanly so existing IE budgets and unit tests remain byte-identical.
 */
export function isLegacyIeExciseMultiplier(countryId: string | undefined, rate: number): boolean {
  const code = countryId?.toUpperCase();
  return Boolean(code && LEGACY_EXCISE_MULTIPLIER_COUNTRIES[code] && rate > 30);
}

/**
 * Effective corporate excise rate applied to real operating sectors. For Ireland's
 * legacy multiplier scale (100 = baseline), maps 100 -> 10% so Irish corporations
 * pay a realistic 10% excisable-goods levy rather than 100%.
 */
export function effectiveCorporateExciseRatePct(
  countryId: string | undefined,
  rate: number
): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  if (isLegacyIeExciseMultiplier(countryId, rate)) {
    return Math.min(30, rate * 0.1);
  }
  return Math.min(30, rate);
}

export interface NettedTaxBreakdown {
  totalReceiptsLocal: number;
  realReceiptsLocal: number;
  backgroundReceiptsLocal: number;
  proxyBaseLocal: number;
  realCoveredBaseLocal: number;
  backgroundBaseLocal: number;
}

/**
 * Real-economy + background-economy netting (mirrors `tariffs` in `revenue.ts`).
 *
 * The GDP-derived `proxyBaseLocal` represents the entire national economy. Active
 * player/NPP corporations and banks represent `annualizedCoveredBaseLocal` of that
 * economy and pay `annualizedRealReceiptsLocal` directly from their cash. Netting
 * `annualizedCoveredBaseLocal` out of `proxyBaseLocal` guarantees zero double-counting:
 * `backgroundReceiptsLocal + realReceiptsLocal === totalReceiptsLocal`.
 */
export function nettedUniversalTaxRevenue(input: {
  proxyBaseLocal: number;
  ratePct: number;
  annualizedRealReceiptsLocal?: number;
  annualizedCoveredBaseLocal?: number;
}): NettedTaxBreakdown {
  const proxyBaseLocal =
    Number.isFinite(input.proxyBaseLocal) && input.proxyBaseLocal > 0 ? input.proxyBaseLocal : 0;
  const ratePct = Number.isFinite(input.ratePct) && input.ratePct > 0 ? input.ratePct : 0;
  const realReceiptsLocal =
    Number.isFinite(input.annualizedRealReceiptsLocal) &&
    (input.annualizedRealReceiptsLocal ?? 0) > 0
      ? (input.annualizedRealReceiptsLocal ?? 0)
      : 0;
  const realCoveredBaseLocal =
    Number.isFinite(input.annualizedCoveredBaseLocal) && (input.annualizedCoveredBaseLocal ?? 0) > 0
      ? (input.annualizedCoveredBaseLocal ?? 0)
      : 0;

  if (ratePct <= 0 && realReceiptsLocal <= 0) {
    return {
      totalReceiptsLocal: 0,
      realReceiptsLocal: 0,
      backgroundReceiptsLocal: 0,
      proxyBaseLocal,
      realCoveredBaseLocal,
      backgroundBaseLocal: Math.max(0, proxyBaseLocal - realCoveredBaseLocal),
    };
  }

  const backgroundBaseLocal = Math.max(0, proxyBaseLocal - realCoveredBaseLocal);
  const backgroundReceiptsLocal = backgroundBaseLocal * (ratePct / 100);
  const totalReceiptsLocal = backgroundReceiptsLocal + realReceiptsLocal;

  return {
    totalReceiptsLocal,
    realReceiptsLocal,
    backgroundReceiptsLocal,
    proxyBaseLocal,
    realCoveredBaseLocal,
    backgroundBaseLocal,
  };
}

export interface UniversalTaxSpec {
  key: UniversalTaxKey;
  defaultLabel: string;
  shortLabel: string;
  baseLabel: string;
  description: string;
  minRate: number;
  maxRate: number;
  step: number;
  /** Standard GDP share of the national tax base (before netting real entities). */
  defaultGdpShare: number;
  /** Optional per-country GDP proxy share overrides. */
  countryGdpShares?: Partial<Record<string, number>>;
  /** True when the tax deducts real cash from player/NPP corporations or banks. */
  pullsFromRealEconomy: boolean;
  countryLabels?: Partial<Record<string, string>>;
}

export const UNIVERSAL_TAX_SPECS: Record<UniversalTaxKey, UniversalTaxSpec> = {
  exciseDuty: {
    key: "exciseDuty",
    defaultLabel: "Excise Tax",
    shortLabel: "Excise",
    baseLabel: "Excisable Goods & Fuel",
    description:
      "Targeted duties on fuel, energy, alcohol, tobacco, freight, and excisable goods. Deducted from excisable corporate sectors and netted against the background economy.",
    minRate: 0,
    maxRate: 100,
    step: 0.5,
    defaultGdpShare: 0.08,
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Federal Excise Tax",
      UK: "Fuel, Alcohol & Tobacco Duties",
      DE: "Verbrauchsteuern (Excise)",
      JP: "Liquor & Fuel Excise Duties",
      FR: "Droits d'accise",
      CA: "Federal Excise Duties",
      IE: "Excise Duty",
      CN: "Consumption Excise Tax",
      AU: "Commonwealth Excise",
    },
  },
  carbonTax: {
    key: "carbonTax",
    defaultLabel: "Carbon Tax",
    shortLabel: "Carbon",
    baseLabel: "Carbon-Exposed Output",
    description:
      "Emissions levy weighted by each plant's active production method. Solar, wind, hydroelectric, nuclear, fusion, and direct air capture pay 0%; gas pays 45%; coal and heavy fossil pay full rate.",
    minRate: 0,
    maxRate: 100,
    step: 0.5,
    defaultGdpShare: 0.06,
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Federal Carbon Tax",
      UK: "Carbon Price Support",
      DE: "CO2-Steuer (Carbon Levy)",
      JP: "Global Warming Countermeasure Tax",
      FR: "Taxe carbone",
      CA: "Federal Carbon Pricing",
      SE: "Koldioxidskatt (Carbon Tax)",
    },
  },
  resourceWindfallTax: {
    key: "resourceWindfallTax",
    defaultLabel: "Resource & Windfall Tax",
    shortLabel: "Resource",
    baseLabel: "Extraction & Energy Profits",
    description:
      "Profit surcharge on mining, oil, gas, and energy producers. Only taxes positive profits so struggling producers are never pushed into insolvency.",
    minRate: 0,
    maxRate: 100,
    step: 1,
    defaultGdpShare: 0.025,
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Resource & Windfall Profits Tax",
      UK: "Energy Profits Levy",
      AU: "Petroleum & Resource Rent Tax",
      NO: "Petroleum & Resource Surtax",
      RU: "Mineral Extraction Tax (NDPI)",
      CA: "Resource Windfall Levy",
      BR: "Resource Royalties & Windfall",
    },
  },
  digitalServicesTax: {
    key: "digitalServicesTax",
    defaultLabel: "Digital Services Tax",
    shortLabel: "Digital",
    baseLabel: "Digital & Platform Turnover",
    description:
      "Turnover levy on software, AI platforms, cloud data centers, digital media, and online marketplaces. Legacy hardware and broadcast pay reduced shares.",
    minRate: 0,
    maxRate: 100,
    step: 0.5,
    defaultGdpShare: 0.045,
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Digital Services Levy",
      UK: "Digital Services Tax",
      FR: "Taxe GAFA (Digital Services)",
      DE: "Digitalsteuer",
      CA: "Digital Services Tax",
      IT: "Imposta sui Servizi Digitali",
    },
  },
  stampDuty: {
    key: "stampDuty",
    defaultLabel: "Financial Transaction & Stamp Duty",
    shortLabel: "Stamp Duty",
    baseLabel: "Securities & Documented Transfers",
    description:
      "Low-rate levy on financial transactions, securities trades, and property transfers. Pulls from financial corporations, exchange trades, and the background transfer base.",
    minRate: 0,
    maxRate: 100,
    step: 0.1,
    defaultGdpShare: 0.12,
    countryGdpShares: {
      CN: 0.02,
    },
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Financial Transaction Tax",
      UK: "Stamp Duty Reserve Tax",
      CN: "Stamp Duty (印花税)",
      IE: "Stamp Duty",
      FR: "Taxe sur les transactions financieres",
      DE: "Finanztransaktionssteuer",
      JP: "Securities & Stamp Duty",
    },
  },
  bankLevy: {
    key: "bankLevy",
    defaultLabel: "Bank & Financial Levy",
    shortLabel: "Bank Levy",
    baseLabel: "Banking Sector Liabilities",
    description:
      "Annual balance-sheet levy on private chartered banks and financial institutions. Pulls cash from bank reserves and financial corporations, netted against the national banking base.",
    minRate: 0,
    maxRate: 100,
    step: 0.1,
    defaultGdpShare: 0.35,
    pullsFromRealEconomy: true,
    countryLabels: {
      US: "Systemic Bank Levy",
      UK: "Bank Levy",
      DE: "Bankenabgabe",
      FR: "Taxe de risque systemique",
      JP: "Financial Stability Levy",
    },
  },
  estateTax: {
    key: "estateTax",
    defaultLabel: "Inheritance & Estate Tax",
    shortLabel: "Estate Tax",
    baseLabel: "Annual Estate Transfers",
    description:
      "Progressive tax on large intergenerational household wealth transfers. Raises revenue from accumulated estates without draining active corporate operating cash.",
    minRate: 0,
    maxRate: 100,
    step: 1,
    defaultGdpShare: 0.018,
    pullsFromRealEconomy: false,
    countryLabels: {
      US: "Federal Estate Tax",
      UK: "Inheritance Tax (IHT)",
      DE: "Erbschaftsteuer",
      JP: "Inheritance Tax (Sozokuzei)",
      FR: "Droits de succession",
      IE: "Capital Acquisitions Tax",
      KR: "Inheritance & Gift Tax",
    },
  },
  wealthTax: {
    key: "wealthTax",
    defaultLabel: "Net Wealth Tax",
    shortLabel: "Wealth Tax",
    baseLabel: "Top-Tier Household Net Worth",
    description:
      "Annual levy on top-tier household net worth above high exemptions. High rates generate substantial receipts but weigh on investor confidence and capital formation.",
    minRate: 0,
    maxRate: 100,
    step: 0.25,
    defaultGdpShare: 1.6,
    pullsFromRealEconomy: false,
    countryLabels: {
      US: "Federal Net Wealth Tax",
      UK: "Annual Wealth Levy",
      FR: "Impot sur la fortune (ISF)",
      DE: "Vermoegensteuer",
      ES: "Impuesto sobre el Patrimonio",
      NO: "Formuesskatt (Wealth Tax)",
      CH: "Wealth Tax",
    },
  },
};

export function universalTaxProxyGdpShare(
  key: UniversalTaxKey,
  countryId?: string,
  rate?: number
): number {
  const code = countryId?.toUpperCase();
  if (key === "exciseDuty" && isLegacyIeExciseMultiplier(code, rate ?? 0)) return 0.015;
  const spec = UNIVERSAL_TAX_SPECS[key];
  return (code ? spec.countryGdpShares?.[code] : undefined) ?? spec.defaultGdpShare;
}

export function universalTaxProxyBase(
  key: UniversalTaxKey,
  gdp: number,
  countryId?: string,
  rate?: number
): number {
  const safeGdp = Number.isFinite(gdp) && gdp > 0 ? gdp : 0;
  return safeGdp * universalTaxProxyGdpShare(key, countryId, rate);
}

export function universalTaxDisplayLabel(
  countryId: string | undefined,
  key: UniversalTaxKey
): string {
  const spec = UNIVERSAL_TAX_SPECS[key];
  const code = countryId?.toUpperCase();
  return (code && spec.countryLabels?.[code]) || spec.defaultLabel;
}

export function universalTaxDescription(key: UniversalTaxKey): string {
  return UNIVERSAL_TAX_SPECS[key].description;
}

export function universalTaxBaseLabel(key: UniversalTaxKey): string {
  return UNIVERSAL_TAX_SPECS[key].baseLabel;
}

export function isUniversalTaxKey(value: string): value is UniversalTaxKey {
  return (UNIVERSAL_TAX_KEYS as readonly string[]).includes(value);
}
