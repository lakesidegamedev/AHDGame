import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * South Korea's economy (2027-default continuity calibration, denominated in KRW).
 * Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "KRW" as CurrencyCode;
const nationalPolicyStateId = "kr_national";
const legislationScope = "kr";
const economicBaseline = {
  gdpGrowth: 2.2,
  tradeGrowth: 3.4,
};
const baselineMonetary = {
  targetInflation: 2.0,
  neutralPrimeRate: 3.0,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  technology: 20,
  manufacturing: 18,
  financial: 11,
  retail: 9,
  construction: 7,
  chemical_industries: 7,
  energy: 5,
  telecommunications: 5,
  healthcare: 5,
  logistics: 5,
  defense: 4,
  real_estate: 2,
  agriculture: 1,
  extraction: 1,
};
const repEcon = {
  gdp: 2_620_000_000_000_000,
  population: 51_500_000,
};
const costScaleAnchors = {
  gdpLow: 400_000_000_000_000,
  popLow: 30_000_000,
  scaleLow: 0.45,
  gdpHigh: 2_620_000_000_000_000,
  popHigh: 51_500_000,
  scaleHigh: 1.3,
};
const strategicSectors = ["technology", "manufacturing", "defense"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 170_000,
  state: 85_000,
};

export const KR_ECONOMY: CountryEconomy = {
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
  payoutCapPerTurn: 5_000_000,
  sovereignCorpLegalStructure: "generic_corp" as LegalStructureId,
};
