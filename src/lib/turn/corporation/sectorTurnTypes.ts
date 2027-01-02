import type { MarketContext } from "@/lib/market/marketContext";
import type {
  AutomationIndexAccumulator,
  LabourContext,
  WageIndexAccumulator,
} from "@/lib/labour/laborCost";
import type { LabourDemandByState } from "@/lib/labour/labourMarket";
import type { CorporationLookups, SectorCalculationsResult, SectorUpdateOp } from "./types";

/** Read-only turn inputs plus collectors owned by processSectors. */
export interface SectorTurnEnv {
  lookups: CorporationLookups;
  turn: number | undefined;
  currentTurn: number;
  now: Date;
  techTreesEnabled: boolean;
  currentYear?: number;
  commandEconomyEnabled?: boolean;
  labour: LabourContext;
  market: MarketContext;
  isFunded?: boolean;
  fundedReceiptsBySectorId?: ReadonlyMap<
    string,
    import("@/lib/market/producerMarket/fundedSectorRules").FundedReceipt
  >;
  fundedValuationBySectorId?: Map<
    string,
    ReturnType<typeof import("@/lib/turn/corporation/fundedSectorValuation").fundedSectorValuation>
  >;
  wageIndexByState: Map<string, WageIndexAccumulator>;
  automationIndexByState: Map<string, AutomationIndexAccumulator>;
  /**
   * Phase 1 labour market telemetry: per-state sum of every sector's
   * revenue-implied headcount. Accumulated unconditionally (not behind
   * `labour.wagesEnabled`) because desired headcount exists whether or not the
   * wage system is on. The persisted reading feeds the next turn's labour
   * allocation and workforce response.
   */
  labourDemandByState: LabourDemandByState;
  /** Desired-worker-weighted wage bids, kept separate from actual-worker wage telemetry. */
  labourDemandWageIndexByState?: Map<string, WageIndexAccumulator>;
  /**
   * Funded producer turn with gameConfig.fundedHeadcountStage on: the plan's
   * staffed headcount per sector. A sector absent from the map has no plan and
   * employs no one. Undefined = revenue-implied staffing, as before.
   */
  fundedHeadcountBySectorId?: ReadonlyMap<string, { desiredWorkers: number; workers: number }>;
  /**
   * 2027 world only: per-state workers automation methods no longer employ.
   * Presence enables automation crew factors.
   */
  automationDisplacedByState?: Map<string, number>;
  pendingStrikeEvents: SectorCalculationsResult["strikeEvents"];
  pendingCapacityBindingEvents: SectorCalculationsResult["capacityBindingEvents"];
  sectorOps: SectorUpdateOp[];
  /** gameConfig.privateBankingEnabled — gates branch/commodity capacity split. */
  privateBankingEnabled?: boolean;
}

/** Per-sector contributions accumulated by processSectors. */
export interface SectorTurnResult {
  /** Stores only, ₳ per turn: goods resold, reported beside revenue, never inside it. */
  storeGoodsResold?: number;
  /** Size costs the margin stack carried, in points of revenue, for the funded path to charge. */
  fundedSizeCostPp?: number;
  /**
   * Dominance regulatory rate (share of revenue) a funded turn charges on the
   * revenue the plant sold. The plants fade is complete on that path.
   */
  fundedRegulatoryBurdenRate?: number;
  /** Dominance margin penalty (pp) a funded turn applies; recorded instead of the legacy one. */
  fundedDominancePenaltyPp?: number;
  fundedFreightCharge?: number;
  /** Percent state dominance adds to the funded site's operating costs. */
  fundedDominanceCostPct?: number;
  /** Fit, policy, event and monopoly legs a funded turn applies as revenue effects (points of sold revenue). */
  fundedRevenueLegs?: import("@/lib/corporations/rules/revenueEffects").RevenueEffectLegs;
  /** Subsidy points a funded turn pays as its own government credit. */
  fundedSubsidyPp?: number;
  /** Share of the monopoly charge paid to this site as a smaller rival, anchor per turn. */
  fundedRivalPayout?: number;
  /** Revenue the funded plant sold before effects, anchor per turn. */
  fundedSalesRevenue?: number;
  /** Revenue effects that applied on the funded turn, anchor per turn. */
  fundedRevenueEffects?: import("@/lib/corporations/rules/revenueEffects").RevenueEffectLine[];
  /** Government subsidy credited to the company on the funded turn, anchor per turn. */
  fundedSubsidyReceived?: number;
  /** Hourly growth cost at full realization, rescaled onto funded revenue. */
  nameplateHourlyGrowthCost?: number;
  /** Hourly nameplate revenue the growth cost is realized against. */
  nameplateHourlyRevenue?: number;
  /** Exact current-turn input consumption, daily era units, for internal discount settlement. */
  internalSupplyInputUnits?: ReadonlyMap<
    import("@/lib/constants/commodities").CommodityType,
    number
  >;
  /** Exact current-turn daily commodity output for Group discount ceilings. */
  groupSupplyOutputUnits?: ReadonlyMap<string, number>;
  /** Finalize matching discounts before corporation accounting and taxes. */
  applyInternalSupplyDiscount?: (cost: number) => void;

  hourlyRevenue: number;
  newCurrentGrowthRate: number;
  effectiveMargin: number;
  /** Operating, upkeep, growth, and regulatory costs for the turn. */
  costs: number;
  /** Idle-capacity or mothball upkeep already included in costs. */
  plantsUpkeepCost: number;
  /** Workers on the payroll this turn, as written to the sector. */
  workers?: number;
  /** The named legs of `costs`, per turn, for the company's cost record. */
  costParts?: import("@/lib/corporations/rules/costBreakdown").SiteCostParts;
  /** Current wages, inputs and site upkeep in the legacy settlement's anchor currency. */
  reserveEligibleLegacyCost?: number;
  /** Paid construction value still in the outstanding build queue. */
  constructionInProgressAnchor: number;
  /** Capital book value in capital mode, otherwise sector NPV. */
  npvContribution: number;
  /**
   * Fixed base price of one unit of the sector's output mix (plants only, else
   * absent). Funded valuation values units sold at it to measure real output.
   */
  outputMixPriceAnchor?: number;
  commodityMod: number;
  surplusMod: number;
  exportPremiumMod: number;
  macroMod: number;
  stateMetricsCappedTotal: number;
  stateMetricsLegacyTotal: number;
  hourlyGrowthCost: number;
  /** Regulatory compliance cost already included in costs (player policy). */
  regulatoryBurden?: number;
  growthInvestmentAnchor: number;
  stateId: string;
  countryId: string;
}
