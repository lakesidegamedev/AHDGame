import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Taiwan's economy (2027-default continuity calibration, denominated in TWD).
 * Heavily weighted toward semiconductors, advanced technology, and manufacturing.
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "TWD" as CurrencyCode;
const nationalPolicyStateId = "tw_national";
const legislationScope = "tw";
const economicBaseline = {
  gdpGrowth: 3.1,
  tradeGrowth: 4.5,
};
const baselineMonetary = {
  targetInflation: 2.0,
  neutralPrimeRate: 2.0,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  technology: 28,
  manufacturing: 19,
  financial: 10,
  retail: 8,
  chemical_industries: 6,
  energy: 5,
  logistics: 5,
  telecommunications: 4,
  healthcare: 4,
  construction: 4,
  defense: 3,
  real_estate: 2,
  agriculture: 1,
  extraction: 1,
};
const repEcon = {
  gdp: 26_800_000_000_000,
  population: 23_300_000,
};
const costScaleAnchors = {
  gdpLow: 4_000_000_000_000,
  popLow: 15_000_000,
  scaleLow: 0.45,
  gdpHigh: 26_800_000_000_000,
  popHigh: 23_300_000,
  scaleHigh: 1.25,
};
const strategicSectors = ["technology", "manufacturing", "energy"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 165_000,
  state: 82_000,
};

export const TW_ECONOMY: CountryEconomy = {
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
    neutralFederalSalesTax: 5,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 5_000_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
