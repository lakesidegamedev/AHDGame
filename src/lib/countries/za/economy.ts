import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * South Africa's economy (2027-default continuity calibration, denominated in ZAR).
 * Mining/extraction, financial services, manufacturing, and retail anchor the
 * regional mix. Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "ZAR" as CurrencyCode;
const nationalPolicyStateId = "za_national";
const legislationScope = "za";
const economicBaseline = {
  gdpGrowth: 1.8,
  tradeGrowth: 2.5,
};
const baselineMonetary = {
  targetInflation: 4.5,
  neutralPrimeRate: 7.5,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  financial: 15,
  extraction: 14,
  manufacturing: 13,
  retail: 12,
  real_estate: 9,
  logistics: 7,
  energy: 6,
  telecommunications: 4,
  construction: 4,
  agriculture: 4,
  chemical_industries: 3,
  healthcare: 3,
  technology: 3,
  media: 2,
  defense: 1,
};
const repEcon = {
  gdp: 7_800_000_000_000,
  population: 63_800_000,
};
const costScaleAnchors = {
  gdpLow: 1_500_000_000_000,
  popLow: 20_000_000,
  scaleLow: 0.45,
  gdpHigh: 7_800_000_000_000,
  popHigh: 63_800_000,
  scaleHigh: 1.0,
};
const strategicSectors = ["extraction", "energy", "financial"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 85_000,
  state: 42_500,
};

export const ZA_ECONOMY: CountryEconomy = {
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
    neutralFederalSalesTax: 15,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 2_500_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
