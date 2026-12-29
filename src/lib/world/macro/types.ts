import type { CrisisEconomicExposure } from "@/lib/livingConflict/rules/economicExposure";
import type { CommodityType, ExtractableResource } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { WorldEntityId } from "@/lib/world/worldEntityManifest";
import type { BackgroundFiscalState } from "./rules/backgroundBudget";
import type { NationalIndexState } from "./rules/nationalIndex";
import type { NationalPoliticsState } from "./rules/nationalPolitics";
import type { MacroForeignPolicyState } from "./rules/foreignPolicy";
import type { BriefMemory } from "@/lib/country/background/rules/countryBriefs";

/** Aggregate sector slice for a sphere-macro (Tier-2) country. */
export interface MacroSectorState {
  /** Per-turn dollar-equivalent capacity (same units as sector.revenue). */
  capacity: number;
  /** Output efficiency multiplier, typically near 1. */
  productivity: number;
  /** Per-turn dollar-equivalent domestic demand pressure for this sector. */
  domesticDemand: number;
}

/** Held market contribution applied every normal turn until the next macro tick. */
export interface MacroMarketContribution {
  /** Commodity units added to the shared global supply/demand each normal turn. */
  byCommodity: Partial<Record<CommodityType, { supply: number; demand: number }>>;
  /** Sector-level output/demand used for admin diagnostics. */
  bySector: Partial<Record<OperatingSectorType, { output: number; demand: number }>>;
  /** Turn on which this contribution was last recomputed. */
  computedOnTurn: number;
}

/**
 * A background country's realised trade in the funded producer market,
 * read back by the kernel so capacity follows what actually sold.
 */
export interface MacroFundedTrade {
  /** Funded turn this record last folded in. */
  turn: number;
  /** Lagged share of offered export value that sold, 0-1. */
  exportFill: number;
  /** Lagged share of import demand value that was bought, 0-1. */
  importFill: number;
  /** The lagged fills before `turn`, so a retried turn recomputes the same record. */
  prior: { exportFill: number; importFill: number } | null;
  /** That turn's trade, anchor value. */
  last: { offeredValue: number; soldValue: number; requestedValue: number; boughtValue: number };
}

/**
 * Market vs planned aggregate archetype.
 * Planned economies leak into the shared world market and never seed market corporations.
 */
export type MacroEconomicSystem = "market" | "planned";

/**
 * Per-country data-quality report. Fallback fields must remain empty — Tier-2
 * seeds are authored per era and must not inherit modern-preset bundles.
 */
export interface MacroCountryDataQuality {
  provenance:
    | "authored-1953"
    | "authored-2027"
    /** Population and GDP come from public data. The other traits are estimates. */
    | "sourced-scale"
    | "estimated-background"
    | "succession-derived";
  economicSystem: MacroEconomicSystem;
  /** Required fields that were absent or non-positive at seed time. */
  missingFields: string[];
  /** Fields that would have inherited another era/preset (must stay empty). */
  fallbackFields: string[];
}

/**
 * Persistent sphere-macro country document.
 *
 * No firms, balance sheets, NPP corporations, or player offices live here —
 * only aggregate capacity and the held market contribution.
 */
export interface MacroCountryState {
  livingConflictExposure?: CrisisEconomicExposure;
  _id: WorldEntityId;
  entityId: WorldEntityId;
  presetId: string;
  simulationTier: "sphere-macro" | "background-macro";
  /** Persisted so turn processing can query one staggered bucket directly. */
  tickBucket: number;
  displayName: string;
  economicSystem: MacroEconomicSystem;
  population: number;
  /** 0–1 fiscal extractive capacity relative to output. */
  fiscalCapacity: number;
  /** Shared-accounting minor-unit treasury after a ratified federation split. */
  federationTreasuryMinor?: number;
  /** Agreed contribution principal toward the original issuer's creditor contracts. */
  federationDebtResponsibilityMinor?: number;
  /** 0–1 political/economic stability. */
  stability: number;
  /** 0–1 share of aggregate S/D exposed to the shared world market. */
  tradeExposure: number;
  /** Optional shock multiplier applied on the next kernel tick (default 1). */
  shockModifier: number;
  /**
   * Stability times shock the last tick applied to market production (default
   * 1). Fiscal GDP and the national index scale capacity output by the same
   * factor so a shock hits supply, tax base and index together.
   */
  realizedOutputFactor?: number;
  /**
   * Annual real trend growth (0.02 = 2% a year). Absent: the economy does not
   * grow, which is how every pre-2027 macro document behaves. Applied per
   * kernel tick for the turns elapsed, never as a per-turn compounding of the
   * annual rate (see `rules/growth.ts`).
   */
  trendGrowth?: number;
  resources: Partial<Record<ExtractableResource, number>>;
  sectors: Partial<Record<OperatingSectorType, MacroSectorState>>;
  contribution: MacroMarketContribution;
  /** Funded-market trade, background countries on a funded world only; absent otherwise. */
  fundedTrade?: MacroFundedTrade;
  /**
   * 2027 background countries only: national government, approval and
   * elections. Written by the kernel tick; absent until the first one.
   */
  nationalPolitics?: NationalPoliticsState;
  /** 2027 background countries only: the macro-derived national budget state. */
  nationalFiscal?: BackgroundFiscalState;
  /** 2027 background countries only: the investable national index level. */
  nationalIndex?: NationalIndexState;
  /**
   * 2027 background countries only: the scripted foreign policy (stance,
   * tariffs, sanctions, war calls, trade-balance pressure). Written by the
   * kernel tick.
   */
  foreignPolicy?: MacroForeignPolicyState;
  /** 2027 background countries only: what the country briefs last saw (see `countryBriefs`). */
  briefMemory?: BriefMemory;
  /** Last turn on which the bulk background-nation AI batch updated this country. */
  lastBackgroundBatchTurn?: number;
  /** Latest policy outlook written by the bulk background-nation AI batch pass. */
  backgroundPolicyOutlook?: {
    tradeStance: string;
    fiscalStance: string;
    alignmentTilt: number;
    headline: string;
    rationale: string;
    updatedTurn: number;
  };
  dataQuality: MacroCountryDataQuality;
  lastMacroTickTurn: number | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Set when a sovereignty transition dissolves this dependency's macro
   * representation. The document is preserved for history but excluded from
   * world-economic and sphere processing. Absent on all pre-retirement
   * documents — missing counts as active (migration-safe).
   */
  retiredAt?: Date | null;
  /** Transition rule that retired this document, when retired. */
  retiredByRuleId?: string;
  /** Successor entity that replaced this representation, when retired. */
  successorEntityId?: WorldEntityId;
}

export interface MacroCountryDiagnostics {
  entityId: WorldEntityId;
  displayName: string;
  economicSystem: MacroEconomicSystem;
  lastMacroTickTurn: number | null;
  contributionComputedOnTurn: number;
  population: number;
  fiscalCapacity: number;
  stability: number;
  tradeExposure: number;
  shockModifier: number;
  resources: Partial<Record<ExtractableResource, number>>;
  sectors: Partial<Record<OperatingSectorType, MacroSectorState>>;
  sectorContributions: Partial<Record<OperatingSectorType, { output: number; demand: number }>>;
  commodityContributions: Partial<Record<CommodityType, { supply: number; demand: number }>>;
  /** Loud missing/fallback report — empty arrays mean a complete authored seed. */
  dataQuality: MacroCountryDataQuality;
}
