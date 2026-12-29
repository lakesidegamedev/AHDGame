import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Australia's economy (2027-default continuity calibration, denominated in AUD).
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "AUD" as CurrencyCode;
const nationalPolicyStateId = "au_national";
const legislationScope = "au";
const economicBaseline = {
  gdpGrowth: 2.1,
  tradeGrowth: 2.6,
};
const baselineMonetary = {
  targetInflation: 2.5,
  neutralPrimeRate: 3.5,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  extraction: 15,
  financial: 13,
  real_estate: 10,
  energy: 9,
  healthcare: 9,
  construction: 8,
  retail: 8,
  manufacturing: 7,
  agriculture: 5,
  technology: 5,
  logistics: 4,
  telecommunications: 3,
  chemical_industries: 2,
  media: 1,
  defense: 1,
};
const repEcon = {
  gdp: 3_370_504_000_000,
  population: 27_500_000,
};
const costScaleAnchors = {
  gdpLow: 600_000_000_000,
  popLow: 15_000_000,
  scaleLow: 0.3,
  gdpHigh: 3_370_504_000_000,
  popHigh: 27_500_000,
  scaleHigh: 1.05,
};
const strategicSectors = ["extraction", "energy", "agriculture"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 72_000,
  state: 36_000,
};

export const AU_ECONOMY: CountryEconomy = {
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
  payoutCapPerTurn: 1_800_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
