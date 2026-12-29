import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Mexico's economy (2027-default continuity calibration, denominated in MXN).
 * Manufacturing/nearshoring-led mix alongside energy, retail, agriculture, and
 * financial services. Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "MXN" as CurrencyCode;
const nationalPolicyStateId = "mx_national";
const legislationScope = "mx";
const economicBaseline = {
  gdpGrowth: 2.1,
  tradeGrowth: 3.4,
};
const baselineMonetary = {
  targetInflation: 3.5,
  neutralPrimeRate: 8.5,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  manufacturing: 21,
  retail: 13,
  real_estate: 10,
  financial: 8,
  logistics: 8,
  energy: 7,
  extraction: 6,
  construction: 6,
  agriculture: 4,
  telecommunications: 4,
  chemical_industries: 4,
  healthcare: 3,
  technology: 3,
  media: 2,
  defense: 1,
};
const repEcon = {
  gdp: 46_290_360_000_000,
  population: 131_500_000,
};
const costScaleAnchors = {
  gdpLow: 6_000_000_000_000,
  popLow: 30_000_000,
  scaleLow: 0.55,
  gdpHigh: 46_290_360_000_000,
  popHigh: 131_500_000,
  scaleHigh: 1.25,
};
const strategicSectors = ["manufacturing", "energy", "extraction"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 85_000,
  state: 42_500,
};

export const MX_ECONOMY: CountryEconomy = {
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
    neutralFederalSalesTax: 16,
    neutralStateSalesTax: 0,
    treasuryPsRate,
  },
  payoutCapPerTurn: 2_500_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
