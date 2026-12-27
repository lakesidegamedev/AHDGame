import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * India's economy (2027-default continuity calibration, denominated in INR).
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "INR" as CurrencyCode;
const nationalPolicyStateId = "in_national";
const legislationScope = "in";
const economicBaseline = {
  gdpGrowth: 6.5,
  tradeGrowth: 5.5,
};
const baselineMonetary = {
  targetInflation: 4.0,
  neutralPrimeRate: 6.5,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  technology: 12,
  manufacturing: 15,
  agriculture: 13,
  financial: 12,
  retail: 10,
  construction: 8,
  energy: 7,
  telecommunications: 5,
  healthcare: 5,
  chemical_industries: 4,
  logistics: 4,
  extraction: 2,
  real_estate: 2,
  defense: 1,
};
const repEcon = {
  gdp: 375_000_000_000_000,
  population: 1_450_000_000,
};
const costScaleAnchors = {
  gdpLow: 60_000_000_000_000,
  popLow: 500_000_000,
  scaleLow: 0.4,
  gdpHigh: 375_000_000_000_000,
  popHigh: 1_450_000_000,
  scaleHigh: 1.5,
};
const strategicSectors = ["technology", "energy", "manufacturing"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 180_000,
  state: 90_000,
};

export const IN_ECONOMY: CountryEconomy = {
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
    neutralFederalSalesTax: 18,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 5_000_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
