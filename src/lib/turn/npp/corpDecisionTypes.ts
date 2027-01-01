import type { Filter, ObjectId } from "mongodb";
import type { CorporationType, OperatingSectorType } from "@/lib/constants/corporations";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CommodityDominanceSector } from "@/lib/corporations/rules/commodityDominance";
import type { Corporation, CorporateSector, SectorBuildOrder } from "@/lib/db/types";
import type { CeoArchetypeModifiers } from "@/lib/npp/ceoArchetype";
import type { NppStrategyState } from "./corpStrategy";
import type { NppMarketEntryDiagnostic } from "./entryDiagnostics";
import type { FrontierEntryTurnState } from "./frontierEntryCandidate";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import type { NppOperatorObservation } from "@/lib/corporations/nppOperatorTelemetry/rules";

export interface NppCorpDecisionContext {
  /** Whether this operator may start this industry in the current host state. */
  foreignOperationAllowed?: (stateId: string, sectorType: OperatingSectorType) => boolean;
  /** Validated current group direction; absent preserves autonomous behavior. */
  groupDirection?: import("@/lib/corporations/groups/managementTypes").GroupDirection;
  groupRootId?: string;
  /** Group input needs by commodity for a subsidiary directed to supply its group. */
  groupSupplyNeeds?: import("@/lib/corporations/groups/supplyNeeds").GroupSupplyNeeds;
  corp: Corporation;
  sectors: CorporateSector[];
  turn: number;
  now: Date;
  /** Behavior modifiers derived from the CEO NPP personality. */
  modifiers: CeoArchetypeModifiers;
  /** Local units per anchor unit for the corporation liquid currency. */
  fxRate?: number;
  /** Live local-per-anchor rates used to restate host-currency sector revenue. */
  fxByCurrency?: ReadonlyMap<string, number>;
  currentYear?: number;
  techTreesEnabled?: boolean;
  /**
   * World frontier research per operating lane, read once per turn. Opens
   * breakthrough methods to retooling; absent keeps them closed.
   */
  sectorResearchByLane?: ReadonlyMap<string, number>;
  /** Technology diffusion facts for the turn; absent opens methods on the calendar. */
  techDiffusion?: import("@/lib/constants/techTree/diffusion").TechDiffusionSnapshot;
  /** The corp's country runs NPP engine 6 (autonomy v6); absent reads as engine 5. */
  engineSix?: boolean;
  /** The corp's country runs NPP engine 7 (autonomy v7); absent keeps engine 6. */
  engineSeven?: boolean;
  /** Net per-turn debt service in anchor currency; positive is a drag. */
  debtServiceAnchor?: number;
  /** Current funded accounts in anchor currency per turn, with overhead already deducted. */
  settledBudgetBasis?: { revenue: number; incomePreDividends: number };
  /** Persisted strategy memory; absent adopts the legacy expand behavior. */
  strategy?: NppStrategyState;
  strategyEligible?: boolean;
  ordinaryEntryEligible?: boolean;
  /**
   * Widened cohort slot used only when the entry target is logistics in a
   * critical freight shortage. Absent reads as the ordinary slot.
   */
  criticalLogisticsEntryEligible?: boolean;
  /** Same widened slot, minus autopilot corporations, which never borrow. */
  criticalLogisticsShortageEligible?: boolean;
  strategyLoopEnabled?: boolean;
  /**
   * Capped frontier-entry experiment state (issue #991), supplied by the turn
   * shell only when `frontierEntryExperimentEnabled` resolves true. The sets
   * are shared across the whole NPP cohort for the turn and enforce at most
   * one entrant per state-country cohort and one per controlling entity.
   * Absent (or disabled) reads as off and the decision is byte-identical to
   * the legacy path.
   */
  frontierEntry?: FrontierEntryTurnState;
  shortageEntryEligible?: boolean;
  shortageEntryCreditLocal?: number;
  /** Pause new Retail entry/growth while fake supply-derived demand unwinds. */
  retailExpansionPaused?: boolean;
  /**
   * In-memory rival count per (state, sectorType) bucket, excluding the
   * deciding corporation itself. Supplied by the turn shell from data it
   * already holds; absent reads as 0 so pure unit tests stay db-free.
   */
  competitorCountOf?: (stateId: string, sectorType: string, ownCorporationId: string) => number;
  /**
   * Growth multiplier (>= 1) for this corporation in a sector type one firm
   * dominates; 1 for the sector leader and healthy sectors. Absent reads as 1.
   */
  challengerBoostOf?: (sectorType: string, ownCorporationId: string) => number;
  /** Only a dry run for a site the CEO would have to approve. */
  previewAutopilotFounding?: boolean;
  /** Resolved NPP operator permissions; absent derives them from the corporation. */
  operator?: import("@/lib/corporations/rules/operatorPolicy").OperatorPermissions;
  /**
   * First funded turn of the world's market transition (opening turn + 1);
   * absent before the funded market or outside a funded world.
   */
  transitionFirstFundedTurn?: number;
  /**
   * Funded market only: era and tech facts for choosing an entrant's recipe
   * (rules/foundingRecipe). Absent keeps entrants on the standard recipe.
   */
  fundedRecipeWorld?: import("./foundingRecipeChoice").FoundingRecipeWorld;
  /**
   * World epoch when the funded producer market runs; absent on a legacy world.
   * Growth and mothball decisions read funded sell-through under it
   * (rules/fundedSellThrough).
   */
  fundedWorldEpoch?: string;
  /** Per-country allowance of capacity that may start converting this turn; absent = unpaced. */
  conversionBudgetOf?: (
    countryId: string
  ) => import("@/lib/market/producerMarket/transitionRules").ConversionBudget | undefined;
  /** Funded shortage for a recipe (sector type and strategy); absent = funded restart off. */
  fundedRestartPressureOf?: (
    sectorType: string,
    strategyId: string | null | undefined
  ) => number | undefined;
  /** Closed sites this turn may try again (rules/trialReopen); absent outside a funded world. */
  trialReopens?: import("./rules/trialReopen").TrialReopenBook;
  /**
   * Short-lane growth finance (gameConfig.nppShortageGrowthFinanceStage): a
   * short, profitable sector may size one growth step on bank finance below
   * the cash floor. Absent = off, and the decision is unchanged.
   */
  shortageGrowthFinance?: {
    config: import("./rules/shortageGrowthFinance").ShortageGrowthFinanceConfig;
    /** Last turn's book pressure on the sector's main output lane. */
    pressureOf: (sector: CorporateSector) => number | undefined;
  };
  /**
   * gameConfig.nppGrowthPerProductFillStage: >= 1 reads the reinvestment fill
   * gate as the best per-product sell-through (rules/productFill). Absent = off.
   */
  productFillStage?: number;
  /**
   * gameConfig.producerCaptiveDeliveryStage: >= 1 counts own-site deliveries as
   * offtake so captive suppliers are not mothballed on stale zero-sales streaks.
   */
  captiveDeliveryStage?: number;
  /** Player-appointed caretaker mandate. NPP-owned corporations are always active. */
  caretakerMandate?: "active" | "passive";
  /** Turn step represented by this cohort wakeup (1 on full runs, modulus on staggered runs). */
  cohortStepTurns?: number;
  /** Current NPP CEO level in the company's operating lane (1-10). */
  ceoLevel?: number;
  /** Current dynamic CEO alignment (0-100). */
  ceoAlignment?: number;
  /** Current executive compensation tier. */
  compensationTier?: import("@/lib/db/types/corporation").CeoCompensationTier;
  /**
   * Local revenue share lookup shared across the whole cohort, built once per
   * turn from the sector snapshot. Absent reads as no local share.
   */
  localShareOf?: import("./reinvestCandidatePool").LocalShareLookup;
}

/** A composable sector write emitted by the NPP corporation decision engine. */
export type NppSectorUpdateDoc = {
  $set: Record<string, unknown>;
  $push?: Record<string, unknown>;
  $inc?: Record<string, number>;
};

export interface NppCorpDecision {
  corpId: ObjectId;
  /** Capacity book a conversion in this decision consumes from its country's pacing allowance; charged by the caller once the decision is final. */
  conversionCharge?: { countryId: string; cost: number };
  /** Situation flags a player-owned autopilot corp turns into owner advisories. */
  autopilotSignals?: {
    chronicLowFill: boolean;
    debtDominant: boolean;
    /** Sectors the brain would have divested; autopilot keeps them. */
    losingSectors: number;
  };
  /** Budgets autopilot changed this turn, for the owner's record. */
  autopilotBudgetChanges?: import("@/lib/corporations/rules/autopilotBudgetRule").AutopilotBudgetChanges;
  /**
   * Non-cash field writes only. `liquidCapital` MUST NOT appear here — the NPP
   * ops are appended to the corporation bulkWrite AFTER this turn's income
   * `$inc`, so an absolute write of the balance overwrites the credit. See
   * `liquidCapitalDelta` and `nppCashWrite.ts` (ticket #1260).
   */
  updates: Record<string, unknown>;
  /**
   * Net change to `liquidCapital` this decision causes, in the corp's own
   * currency: negative for spending, 0 when the corp spent nothing. Emitted as
   * `$inc` so it composes with the income credit instead of racing it.
   */
  liquidCapitalDelta: number;
  /** Local-currency cash floor that later NPP operator passes must preserve. */
  cashFloorLocal: number;
  /** Exact total founding charge, separate from any reinvestment or borrowed cash. */
  foundingCashLocal?: number;
  foundingCreditLocal?: number;
  sectorUpdates: Array<{
    filter: Filter<CorporateSector> & { _id: ObjectId };
    update: NppSectorUpdateDoc;
  }>;
  newSectors?: Array<{
    stateId: string;
    countryId: string;
    sectorType: CorporationType;
    revenue: number;
    profitMargin: number;
    strategyId?: string;
    starterOrder?: SectorBuildOrder;
  }>;
  divestedSectorIds?: ObjectId[];
  /** Capacity this decision founds, claimed against the market's unmet demand once applied. */
  demandClaims?: Array<{
    stateId: string;
    sectorType: CorporationType;
    units: number;
    countryId: string;
    /** Extraction recipe, so the claim nets the gap of the resource it mines. */
    strategyId?: string | null;
  }>;
  strategy?: NppStrategyState;
  reinvestments?: Array<{
    sectorId: ObjectId;
    sectorType: CorporationType;
    units: number;
    costAnchor: number;
    costLocal: number;
    onlineTurn: number;
  }>;
  /** Cash-ineligible private-sector reinvestment candidates for optional bank finance. */
  constructionFinanceIntents?: Array<{
    sector: CorporateSector;
    order: SectorBuildOrder;
    costLocal: number;
    cashContributionLimitLocal: number;
    /** New-market portion of this order; replacements claim no unmet demand. */
    growthUnits: number;
    priority: number;
    fill: number;
    /** Short-lane growth request (rules/shortageGrowthFinance); ranked under its own cap. */
    shortageGrowth?: { pressure: number; paybackTurns: number };
  }>;
  shortageCreditRequest?: {
    amountLocal: number;
    sectorType: OperatingSectorType;
  };
  entryDiagnostic?: NppMarketEntryDiagnostic;
  /**
   * Capacity-decision telemetry for this corp this turn: one founding
   * observation plus one per evaluated reinvestment candidate, in that order.
   * Aggregated and flushed by the turn shell in a single bulk write.
   */
  capacityObservations?: CapacityDecisionObservation[];
  /** Aggregate-safe summary of this turn's full NPP operator decision. */
  operatorObservation?: NppOperatorObservation;
}

/** World facts needed to price founding builds through the player-equivalent path. */
export interface NppPlantsContext {
  enabled: boolean;
  /** gameConfig.wholePlantsStage on: builds are sized in whole plants. */
  wholePlants?: boolean;
  /** producerCaptiveDeliveryStage >= 3: sector profit is read on the management account. */
  captiveMarketValue?: boolean;
  /** nppDividendAfterTaxStage >= 2: founding and growth hold while cash is at or under the floor. */
  holdExpansionAtCashFloor?: boolean;
  year: number;
  eraUnitScale: number;
  /** Resolved `gameConfig.plantBuildPriceScale`; absent = shipped default. */
  buildPriceScale?: number;
  /** Active share in `[0, 1]` of the 24-turn live BOM build pricing ramp. */
  capexLiveBomShare?: number;
  /** Host-market live-to-base BOM price index for a sector type in a country. */
  liveBomPriceIndexOf?: (sectorType: CorporationType, countryId: string) => number;
  /** Phase 2 material-gated capex active (`gameConfig.materialCapexStage >= 1`). */
  materialCapexEnabled?: boolean;
  /** Host-market live BOM price map for a country (used when `materialCapexEnabled` is true). */
  livePricesOf?: (countryId: string) => Readonly<Partial<Record<CommodityType, number>>>;
  preset: string | undefined;
  primeRateOf: (countryId: string) => number;
  costOfLivingOf: (stateId: string) => number | null;
  /**
   * World demand (units/day) for a commodity, from the lagged price book, or
   * null when unknown. Feeds the commodity-level build toll so an NPP prices
   * capacity the way a player does.
   */
  commodityDemandOf?: (commodity: CommodityType) => number | null;
  /**
   * One state's demand for a commodity from the same price book, or null when
   * unknown. The toll measures state-scoped commodities (freight, local
   * services) against the building sector's own state.
   */
  commodityStateDemandOf?: (commodity: CommodityType, stateId: string) => number | null;
  /** Country demand for freight and construction services (country books). */
  commodityCountryDemandOf?: (commodity: CommodityType, countryId: string) => number | null;
  /**
   * Every sector of a corporation's control group as dominance sectors, set
   * once the group toll stage is on. Absent = price on the corporation alone.
   */
  groupDominanceSectorsOf?: (corporationId: string) => CommodityDominanceSector[];
  /** `gameConfig.commandEconomyEnabled`, for the planned-economy output remap. */
  commandEconomyEnabled?: boolean;
  /** Aggregate corporation share of one (country, sectorType) market. */
  nationalShareOf?: (
    corporationId: ObjectId,
    countryId: string,
    sectorType: CorporationType
  ) => number;
}

/** The sold-share reading world for one decision (rules/fundedSellThrough nppSoldShare). */
export function soldShareWorldOfDecision(
  ctx: Pick<NppCorpDecisionContext, "fundedWorldEpoch" | "transitionFirstFundedTurn" | "turn">
): import("./rules/fundedSellThrough").SoldShareWorld {
  return {
    fundedWorldEpoch: ctx.fundedWorldEpoch,
    firstFundedTurn: ctx.transitionFirstFundedTurn,
    turn: ctx.turn,
  };
}
