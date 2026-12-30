import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Iran's economy (2027-default continuity calibration, denominated in IRR at
 * 42,000 IRR/USD official continuity rate). Energy/sanctioned-economy calibration:
 * high inflation, elevated policy rate, heavy energy/petrochemical/extraction shares.
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "IRR" as CurrencyCode;
const nationalPolicyStateId = "ir_national";
const legislationScope = "ir";
const economicBaseline = {
  gdpGrowth: 1.8,
  tradeGrowth: 1.5,
};
const baselineMonetary = {
  targetInflation: 28.0,
  neutralPrimeRate: 23.0,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  energy: 22,
  extraction: 14,
  chemical_industries: 11,
  manufacturing: 10,
  agriculture: 9,
  construction: 7,
  retail: 7,
  financial: 5,
  logistics: 4,
  defense: 4,
  healthcare: 3,
  telecommunications: 2,
  real_estate: 1,
  technology: 1,
};
const repEcon = {
  gdp: 13_331_808_000_000_000,
  population: 90_000_000,
};
const costScaleAnchors = {
  gdpLow: 2_000_000_000_000_000,
  popLow: 40_000_000,
  scaleLow: 0.4,
  gdpHigh: 13_331_808_000_000_000,
  popHigh: 90_000_000,
  scaleHigh: 1.15,
};
const strategicSectors = ["energy", "extraction", "defense"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 65_000,
  state: 32_500,
};

export const IR_ECONOMY: CountryEconomy = {
  currencyCode,
  nationalPolicyStateId,
  legislationScope,
  economicBaseline,
  monetary: {
    baseline: baselineMonetary,
    byEra: {},
  },
  sectorWeights: {
    base: sectorWeightsBase,
    byEra: {},
  },
  strategicSectors,
  repEcon,
  costScaleAnchors,
  tax: {
    neutralFederalSalesTax: 10,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 2_000_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
