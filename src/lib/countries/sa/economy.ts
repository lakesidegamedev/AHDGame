import type { CountryEconomy } from "../contract";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { LegalStructureId } from "@/lib/constants/legalStructures";

/**
 * Saudi Arabia's economy (2027-default continuity calibration, denominated in SAR).
 * Energy/oil-heavy weighting reflecting hydrocarbon exports alongside Vision 2030
 * diversification. Exchange rates stay in currenciesTables.ts.
 */
const currencyCode = "SAR" as CurrencyCode;
const nationalPolicyStateId = "sa_national";
const legislationScope = "sa";
const economicBaseline = {
  gdpGrowth: 3.1,
  tradeGrowth: 3.6,
};
const baselineMonetary = {
  targetInflation: 2.2,
  neutralPrimeRate: 5.0,
};
const sectorWeightsBase: Partial<Record<OperatingSectorType, number>> = {
  energy: 28,
  extraction: 16,
  chemical_industries: 11,
  construction: 9,
  financial: 8,
  retail: 7,
  logistics: 5,
  manufacturing: 5,
  real_estate: 3,
  telecommunications: 3,
  defense: 2,
  healthcare: 2,
  technology: 1,
};
const repEcon = {
  gdp: 4_200_000_000_000,
  population: 37_500_000,
};
const costScaleAnchors = {
  gdpLow: 600_000_000_000,
  popLow: 20_000_000,
  scaleLow: 0.5,
  gdpHigh: 4_200_000_000_000,
  popHigh: 37_500_000,
  scaleHigh: 1.2,
};
const strategicSectors = ["energy", "extraction", "chemical_industries"] as OperatingSectorType[];
const treasuryPsRate = {
  national: 85_000,
  state: 42_500,
};

export const SA_ECONOMY: CountryEconomy = {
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
