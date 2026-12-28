import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Argentina's economy (2027-default continuity calibration, denominated in ARS).
 * Balanced across Pampa agriculture, manufacturing, financial services, Vaca Muerta
 * energy, retail, logistics, lithium extraction, and software/technology.
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "ARS" as CurrencyCode;
const nationalPolicyStateId = "ar_national";
const legislationScope = "ar";
const economicBaseline = {
  gdpGrowth: 3.2,
  tradeGrowth: 4.5,
};
const baselineMonetary = {
  targetInflation: 18.0,
  neutralPrimeRate: 24.0,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  agriculture: 14,
  manufacturing: 14,
  financial: 11,
  retail: 11,
  energy: 10,
  real_estate: 8,
  logistics: 7,
  extraction: 6,
  technology: 5,
  telecommunications: 4,
  chemical_industries: 3,
  construction: 3,
  healthcare: 2,
  media: 1,
  defense: 1,
};
const repEcon = {
  gdp: 750_000_000_000_000,
  population: 47_000_000,
};
const costScaleAnchors = {
  gdpLow: 120_000_000_000_000,
  popLow: 15_000_000,
  scaleLow: 0.45,
  gdpHigh: 750_000_000_000_000,
  popHigh: 47_000_000,
  scaleHigh: 1.0,
};
const strategicSectors = ["energy", "agriculture", "extraction"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 85_000,
  state: 42_500,
};

export const AR_ECONOMY: CountryEconomy = {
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
    neutralFederalSalesTax: 21,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 2_500_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
