import type { SectorCrisisEffects } from "@/lib/crises/rules/sectorCrisisEffects";
import type { SiteStatement } from "@/lib/corporations/rules/siteStatement";
import type { SettledProductSales } from "@/lib/corporations/rules/settledProductSales";
import type { UnsoldReading } from "@/lib/corporations/rules/unsoldReason";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { StateMetricMarginContribution } from "@/lib/corporations/stateMetricMarginTypes";
import type { PlantSectorSplitQuote } from "@/lib/corporations/plantSectorSplit";
import type { RetoolHint } from "@/lib/corporations/retoolHint";
import type { StateLabourPoolView } from "@/lib/labour/rules/stateLabourPool";
import type { SectorFreightState } from "@/lib/logistics/rules/stateFreightView";

export interface SectorData {
  _id: string;
  stateId: string;
  countryId?: string;
  stateName: string;
  sectorType: OperatingSectorType;
  /** Authoritative news-media advertising output factor from commodity accounting. */
  mediaAdvertisingCampaignFactor?: number;
  sectorLabel: string;
  displayName?: string | null;
  /** Target growth rate (% per game year, 48 turns), player-set goal that currentGrowthRate ticks toward */
  targetGrowthRate: number;
  /** Current active growth rate (% per game year, 48 turns), ticks toward targetGrowthRate at ~0.5pp/turn */
  currentGrowthRate: number;
  /** Legacy field for backwards compatibility, use targetGrowthRate/currentGrowthRate */
  growthRate?: number;
  currentGrowthCost: number;
  revenue: number;
  workers: number;
  workersDesired?: number;
  labourStaffingFactor?: number;
  /**
   * The sector's state labour pool: workers available there against workers
   * every employer there wants. Null when the state has no readings yet.
   */
  stateLabourMarket?: StateLabourPoolView | null;
  productionPolicy: number;
  productionPolicyLevel: number;
  /** Labour system: CEO wage-level lever (1.0 = baseline). */
  wageLevel?: number;
  /** Labour system: this sector's pay level relative to the median sector (e.g. 0.55 = 55%). */
  payVsMedian?: number;
  /** Labour system: minimum-wage cost uplift on this sector (0 = floor doesn't bind). */
  minWageUplift?: number;
  minWageKaitzRatio?: number;
  unionLawBias?: number;
  /** v3 Phase 5/6: NPC unionization pressure, 0-100. */
  unionization?: number;
  workerExpectationIndex?: number | null;
  /** v3 Phase 6: whether a strike is currently active on this sector. */
  strikeActive?: boolean;
  /** v3 Phase 7a: turn after which this sector's CEO may attempt another union-busting action, or null. */
  bustingCooldownUntilTurn?: number | null;
  /** Server-quoted up-front cash cost for union-busting in corporation currency. */
  bustingCost?: number;
  /** v3 Phase 8 (code-review fix #11): a wage demand from an owned union targeting this sector's industry, or null. */
  unionWageDemand?: number | null;
  /** v3 Phase 8: id of the union covering this country's industry, including a vacant union. */
  unionId?: string | null;
  /** Seeded display name of the union covering this country's industry. */
  unionName?: string | null;
  representingUnionId?: string | null;
  representingUnionName?: string | null;
  representingUnionApproval?: number | null;
  /** Public signal only: strong underground organizing during an active ban. */
  undergroundUnrest?: boolean;
  createdAt: string;
  /** Active for-sale listing, null when not on the secondary market */
  forSale?: {
    foreclosed?: boolean;
    pledged?: boolean;
    listedAt: string;
    /** Asking price in ₳ (anchor) */
    priceAnchor: number;
    /** NPV in ₳ at listing time */
    npvAnchor: number;
  } | null;
}

export interface CorporationRef {
  mediaEditorialEnabled?: boolean;
  editorialStance?: { economic: number; social: number };
  _id: string;
  sequentialId?: number;
  name: string;
  countryId?: string;
  brandColor?: string;
  logoUrl?: string | null;
  /** Private corporations are not on any exchange. */
  isPrivate?: boolean;
  /** Currency code for sector.revenue / maintenance / growthCost / tax (v0.2.6). */
  liquidCurrencyCode?: string;
  /** True when the owning corp is a National Corporation, market actions (attack) are blocked. */
  isStateOwned?: boolean;
  /**
   * R&D score, drives corp-side prospecting success odds/yield
   * (prospectCorpSuccessChance / prospectCorpRdMult). Assumed added to the
   * sector-detail API response alongside the existing labourEnabled-style
   * flags; absent = 0 (25% floor odds).
   */
  rdScore?: number;
  /**
   * True when the company's own type or secondary type is extraction, the only
   * companies the server lets launch a survey. Absent = not offered.
   */
  canProspect?: boolean;
}

export interface CeoRef {
  name: string;
  sequentialId?: number;
  avatarUrl?: string;
}

export interface CommodityFlow {
  commodity: string;
  label: string;
  icon: string;
  colors: string;
  unit: string;
  units: number;
  rate: number;
  basePrice: number;
  globalPrice: number;
  nationalPrice: number;
  regionalPrice: number;
  marketPrice: number;
  /** Exact explanation of the global leg used by this regional price. */
  priceAttribution?: import("@/lib/market/priceAttribution").CommodityPriceAttribution;
  /**
   * Demand rows only: the per-unit price the engine actually bills for this
   * input (base price through the revenue realization function,
   * clamp(globalRatio^0.5, 0.7, 1.5)). The physical P&L inputs line sums
   * units x this. Absent on supply rows.
   */
  billedUnitPrice?: number;
  /** Weight of this commodity as % of total supply or demand rate */
  weight: number;
  /** This commodity's individual contribution to the margin modifier (in %) */
  priceImpact: number;
  /** demand/supply ratio for inputs. >1 = shortage, null if supply-side or no data */
  shortageRatio?: number | null;
  /**
   * Price realization (marketSystemMode >= "realization"), supply rows only:
   * the per-commodity revenue factor clamp((lagged price/base)^0.5, 0.7, 1.5)
   * and the underlying price-over-base ratio. undefined when the mode is off.
   */
  realizationFactor?: number;
  realizationPriceOverBase?: number;
  /**
   * Throughput coupling (marketSystemMode >= "clearing"), demand rows only:
   * fraction of this input's demand the market can satisfy (0, 1).
   * undefined when the mode is off.
   */
  inputAvailability?: number;
  /**
   * Demand rows with a settled receipt: this plant's own needed, arrived and
   * missing units a day for last settled turn, and the blocker when short.
   * Unlike `inputAvailability` (the whole world market), this is the plant.
   */
  inputReceipt?: import("@/lib/corporations/rules/inputShortageReading").InputShortageReading;
  /**
   * Market clearing (marketSystemMode >= "clearing"), supply rows only: the
   * share of THIS output that actually sold last turn (0, 1). The Pricing
   * panel's headline blends every output together, so this is what tells a
   * multi-output sector which commodity is the one sitting unsold.
   */
  soldFraction?: number;
  /**
   * Where `soldFraction` came from: the funded settlement, or the legacy market
   * estimate for a plant with no funded record. Absent on older payloads.
   */
  soldFractionBasis?: "settlement" | "estimate";
  /** CEO-only physical settlement, per turn. */
  settledSales?: SettledProductSales;
  settledLanePrices?: { book: string; price: number }[];
  /** CEO-only: who bought outside sales (market-wide) and why the price sat where it did. */
  outsideBuyers?: import("@/lib/corporations/rules/outsideBuyerReading").OutsideBuyerReading;
  /**
   * Supply rows, CEO only: output this plant handed to the company's own other
   * sites last turn. Not a sale, so no revenue; `valueAnchor` is the units at
   * the plant's asking price, in ₳.
   */
  ownSite?: { units: number; share: number; valueAnchor: number };
  /**
   * Supply rows, CEO only: why part of this output went unsold last turn, from
   * the plant's ask against what buyers in its book paid.
   */
  unsold?: UnsoldReading;
  /**
   * Demand rows, CEO only, short inputs only: the company's other sites made
   * this input last turn, and why that output did not cover this plant.
   */
  ownSupply?: {
    sourceStateIds: string[];
    sourceStateNames: string[];
    reasons: import("@/lib/corporations/rules/ownSupplyReach").OwnSupplyReachReason[];
    /** Funded only: what the company's other sites made and where it went, units a day. */
    output?: import("@/lib/corporations/rules/ownSupplyReach").OwnSupplyOutput;
  };
  /**
   * Market clearing, supply rows only: this output's share of last turn's
   * realized revenue (0-1, summing to ~1 across outputs). Splits the blended
   * average sale price into a price per product on a multi-output sector.
   */
  revenueShare?: number;
  /**
   * Supply rows with a funded sale record: what each unit of this output sold
   * for last settled turn (its settled revenue over units sold), in ₳. Absent
   * when none sold.
   */
  settledUnitPrice?: number;
  /**
   * Extraction sectors only. Ratio of actual to theoretical output (0, 1).
   * 0 = no deposits in this state. undefined = not applicable or uncapped.
   */
  capacityMultiplier?: number;
}

export interface CommoditySupplyDemandBlendPct {
  /** Shares of global / national / regional S&D in commodity margin (−100 to 100 scale weights, sum ~100%) */
  global: number;
  national: number;
  local: number;
}

export interface CommoditiesData {
  supplies: CommodityFlow[];
  demands: CommodityFlow[];
  freightState?: SectorFreightState;
  commodityMarginModifier: number;
  commoditySupplyDemandBlendPct?: CommoditySupplyDemandBlendPct;
  /**
   * Price realization (marketSystemMode >= "realization"): the multiplier
   * applied to this sector's realized revenue. `applied` is last turn's
   * persisted value; `projected` is recomputed from current lagged prices.
   * undefined when the mode is off (no UI shown).
   */
  priceRealization?: {
    applied: number | null;
    projected: number;
  };
  /**
   * Throughput coupling (marketSystemMode >= "clearing"): input-availability
   * throttle on realized output. `applied` and `bindingInput` are last turn's
   * recorded result; `projected` is the unramped Leontief minimum from current
   * world balances. undefined when the mode is off.
   */
  throughput?: {
    applied: number | null;
    projected: number;
    bindingInput: string | null;
    /** Lowest throttle a shortage can apply (engine governor floor). */
    floor?: number;
  };
}

/**
 * Posted-price clearing (marketSystemMode >= "clearing"): the CEO's posture
 * plus last turn's clearing telemetry. Present only when the mode is on.
 */
/**
 * Capital tier (marketSystemMode >= "capital"): capacity, utilization and
 * per-unit economics, computed, not stored. Present only when the mode is on.
 */
export interface CapitalData {
  /** Productive capacity, output units/day. */
  stock: number | null;
  /** Output the current revenue base implies at full throughput. */
  impliedUnits: number;
  /** Share of installed capacity currently required by implied output. */
  utilization: number | null;
  /** Capacity sufficiency factor used to gate output: min(1, stock / implied output). */
  capacityCoverage: number | null;
  /** Installed capacity currently required by implied output, units/day. */
  capacityUsed: number | null;
  depreciationPerTurn: number;
  unit: {
    price: number | null;
    labour: number | null;
    inputs: number | null;
    capitalCharge: number | null;
    margin: number | null;
  };
}

export interface PricingData {
  /** Price target against the market (-0.5 to 1); null is the market price. */
  posture: number | null;
  /** Every price control, for viewers who may change them. */
  setting?: import("@/lib/corporations/rules/controlPanel").PricingSetting;
  /** Share of last turn's sales that went on inputs, goods given to own sites included. */
  inputShare?: number | null;
  /**
   * Posture the legacy market pass used last turn (auto sectors included).
   * Null for a plant with a funded sale record, which sells at its asking price.
   */
  effectivePosture: number | null;
  /** Funded settlement or legacy market estimate; absent on older payloads. */
  salesBasis?: "settlement" | "estimate";
  /**
   * CEO only: last turn's asking price per output, what this plant was paid on
   * average, and its lane's clearing price, anchor per unit.
   */
  asks?: {
    commodity: string;
    askingUnitPrice: number;
    paidUnitPrice: number | null;
    marketUnitPrice: number | null;
    offeredUnits?: number;
    soldUnits?: number;
    unitCost?: number | null;
    bookDemandRatio?: number | null;
    /** The owner's lowest price, and whether it held the ask up. No unitCost = no cost recorded yet. */
    priceFloor?: { markup: number; unitCost?: number; held?: true };
  }[];
  /** Share of output that found a buyer last turn. */
  soldFraction: number | null;
  /** Share of output handed to the company's own sites last turn (CEO only). Not a sale. */
  ownSiteFraction?: number | null;
  /**
   * Funded: revenue over what the units put up for outside sale would have
   * earned at the asking price. Estimate: the legacy ramped clearing multiplier.
   */
  clearingFactor: number | null;
  /**
   * Corp's established price-identity norm, owner/CEO only, drives the gouging
   * warning. Absent: feature off or non-owner viewer.
   */
  brandPostureNorm?: number | null;
  /** Primary output's state (or national fallback) supply/demand balance for glut warnings. */
  localMarketBalance?: {
    commodity: string;
    scope: "state" | "national";
    supply: number;
    demand: number;
    ratio: number;
    oversupplied: boolean;
  };
}

export interface AvailableStrategy {
  id: string;
  name: string;
  description: string;
  /**
   * Extraction only, projected gross ₳/turn under this strategy at current
   * lagged prices, capacity-clamped per resource. null when not applicable
   * (non-extraction sector) or redacted.
   */
  projectedRevenuePerTurn?: number | null;
  /**
   * Percentage points this strategy would move the EFFECTIVE MARGIN by, at
   * today's commodity prices. Computed server-side with the engine's own
   * `computeBlendedMarginModifiers` over the strategy's supply/demand mix, then
   * diffed against the live sector's commodity modifier. Applies to every sector
   * type. null when redacted.
   */
  projectedMarginDelta?: number | null;
  /** Funded-world projected operating margin percentage under this strategy. */
  projectedMarginPct?: number | null;
  /** Funded-world projected signed net operating profit delta per turn. */
  projectedNetProfitDeltaPerTurn?: number | null;
  /**
   * Fractional change to REALIZED REVENUE via price realization under this
   * strategy (0.08 = +8%). The revenue half of the trade-off; pair with
   * `projectedMarginDelta` for the whole picture. null when redacted.
   */
  projectedRealizationDelta?: number | null;
  /**
   * Plants tier (D9): retooling re-denominates existing capacity into the new
   * output mix at equal value. This is the ratio the retool applies, and
   * `capacityAfterRetool` is the unit count the sector would hold afterwards.
   * Present in every mode; only the plants layout reads it.
   */
  capacityRescaleRatio?: number;
  capacityAfterRetool?: number | null;
  /**
   * Retool fee for switching to this strategy, in ₳. Below the sector-wide
   * `retoolCost` when converting off a retired method onto a named successor.
   */
  retoolCost?: number;
  /** Multiplier on the base retool fee: 1, or the sunset conversion discount. */
  retoolCostMultiplier?: number;
  /** Strategy is gated by decade or an unlocked tech node. */
  locked?: boolean;
  lockReason?: string | null;
  /** For a diffusion lock: the year the method reaches the sector's country. */
  lockOpensYear?: number | null;
  minDecade?: string | null;
}

export interface StrategyData {
  currentStrategyId: string;
  /** Strategy catalog the sector runs (vehicles resolve to their operating lane). */
  /** Whether media operating-model strategies are offered in this world. */
  mediaOperatingModelsEnabled?: boolean;
  currentStrategyName: string;
  isTransitioning: boolean;
  isReversing: boolean;
  transitionFromStrategyId: string | null;
  transitionStartTurn: number | null;
  transitionProgress: number | null;
  transitionMarginPenalty: number;
  cancelCost: number;
  reversalTurns: number;
  cooldownUntilTurn: number | null;
  cooldownRemaining: number;
  retoolCost: number;
  availableStrategies: AvailableStrategy[];
  currentTurn: number;
}

export interface Margins {
  base: number;
  // Universal modifiers
  unemploymentModifier: number;
  gridReliabilityModifier: number;
  corruptionModifier: number;
  // Sector-type-specific modifiers (null = not applicable)
  workforceSkillModifier: number | null;
  crimeRateModifier: number | null;
  broadbandModifier: number | null;
  roadConditionModifier: number | null;
  carbonEmissionsModifier: number | null;
  costOfLivingModifier: number | null;
  commodityModifier: number;
  homeLocationModifier: number;
  stateSectorSpecializationModifier: number;
  sectorTypeMatchModifier: number;
  /** State enterprise efficiency (pp, <= 0). 0 for private corps. */
  soeEfficiencyModifier?: number;
  /** Expropriation-risk drag from low investor confidence (pp). 0 for state enterprises. */
  expropriationRiskModifier?: number;
  /** Fit with the host country's economic model (pp, signed). */
  economicModelAlignmentModifier?: number;
  sprawlModifier: number;
  inflationModifier: number;
  debtToGdpModifier: number;
  deficitToGdpModifier: number;
  typeSwitchModifier: number;
  strategyTransitionModifier: number;
  /** Tariff penalty for foreign corps operating in this country. 0 for domestic. */
  foreignTariffModifier: number;
  /** Supply-chain friction cost for domestic corps when tariffs are active. 0 for foreign. */
  domesticTariffMalus: number;
  /** Government subsidy bonus (+15pp per qualifying active federal/state program). */
  subsidyModifier: number;
  /** Margin penalty for dominant sectors (>50% market share). 0 to -15pp. */
  dominanceMarginPenalty: number;
  /**
   * Regulatory burden expressed as a margin-pp equivalent for the breakdown UI.
   * The actual deduction is from revenue (not margin) but it costs the corp
   * the same amount, so we surface it alongside the margin modifiers.
   */
  dominanceRegulatoryBurdenPp: number;
  /** Margin penalty for sectors held at productionPolicyLevel < 0 long-term. */
  sustainedNegativeProductionPenalty: number;
  /** Active-crisis margin penalty (decaying disaster/infrastructure effects on
   *  sectors in this state). Negative pp; matches the turn-engine blend. */
  crisisMarginPenalty?: number;
  crisisEffects?: SectorCrisisEffects;
  /** Active crises driving `crisisMarginPenalty`, for linking to the crisis page. */
  activeCrises?: { id: string; name: string }[];
  /** Strategy-aware state metric total. */
  stateMetricsModifier?: number;
  /** Temporary comparison against the previous sparse state metric system. */
  legacyStateMetricsModifier?: number;
  /** Top positive/negative metric contributions behind stateMetricsModifier. */
  stateMetricContributions?: StateMetricMarginContribution[];
  effective: number;
  /** Global / national / regional weighting for commodity margin (matches turn simulation). */
  commoditySupplyDemandBlendPct?: CommoditySupplyDemandBlendPct;
  // Raw metric values for display context
  unemploymentRate: number | null;
  gridReliability: number | null;
  corruptionIndex: number | null;
  workforceSkill: number | null;
  crimeRate: number | null;
  broadbandAccess: number | null;
  roadCondition: number | null;
  carbonEmissions: number | null;
  costOfLiving: number | null;
  inflationRate: number | null;
  debtToGdpRatio: number | null;
  deficitToGdpPct: number | null;
}

export interface Financials {
  /** Same statement as the plants panel, restated into corporation currency. */
  siteStatement?: SiteStatement | null;
  revenue: number;
  /** Realized revenue after all realization legs (capacity/clearing/throughput/capital/strike/embargo). */
  realizedRevenue?: number;
  /** True when this sector is currently under a total-embargo suppression. */
  embargoSuspended?: boolean;
  /** Operating/maintenance cost, shown NET of labour when the labour system is on. */
  maintenance: number;
  /** Labour/wage cost carved out of maintenance (0 when wages are disabled). */
  laborCost: number;
  growthCost: number;
  /** Tech-tree growth cost reduction in percentage points (0 when none or feature off). */
  techGrowthCostReductionPct?: number;
  profit: number;
  /** Federal corporate tax rate for this sector's country (%). */
  federalTaxRate: number;
  /** State/regional corporate tax rate for this sector's state (%). */
  stateTaxRate: number;
  /**
   * Approximate federal tax on this sector's own operating profit at the current rate.
   * Actual per-turn deduction apportions corp-level overhead across sectors by revenue
   * share, see corporation Financials tab for exact totals.
   */
  federalTaxApprox: number | null;
  taxAssessmentTurn?: number | null;
  /** Same as federalTaxApprox but for the sector's state/regional rate. */
  stateTaxApprox: number | null;
  /** This sector's revenue-weighted share of corp-level overhead (marketing + logistics + CEO salary). */
  corpOverheadShare: number | null;
  /** Net Profit minus the overhead share, floored at zero, the base the tax rates apply to. */
  taxableIncome: number | null;
}

export interface Competitor {
  corporationName: string;
  corporationId?: string;
  corporationSequentialId?: number;
  brandColor?: string;
  revenue: number;
  marketShare: number;
  /**
   * True when this rival is part of the autonomous NPP field rather than another
   * player's company. The market panel folds these into one arc and one
   * collapsed list group. Absent on payloads served before that shipped, which
   * reads as player-owned and renders the way it always did.
   */
  isNpp?: boolean;
}

export interface AttackInfo {
  canAttack?: boolean;
  attackCost: number;
  userMarketingStrength: number;
  userLiquidCapital: number;
  userLiquidCurrencyCode?: string | null;
  stateId: string;
  countryId?: string;
  plantCount?: number;
  plantSplitQuote?: PlantSectorSplitQuote;
  /** The viewed sector's current effective profit margin (%). Used to estimate net income. */
  sectorEffectiveMargin?: number;
}

export interface Market {
  totalMarket: number;
  marketShare: number;
  competitors: Competitor[];
  /** What the strongest-marketing rival here could take in a sector split, and its odds. */
  attackExposure?: {
    rivalName: string;
    plantsAtRisk: number;
    plantCount: number;
    successProbability: number;
  } | null;
}

/**
 * Why the money figures (revenue, profit, margin, wages, the plants money
 * panel) are or are not on screen. Sent on every response so a withheld value
 * renders as a labelled "Hidden" state instead of a bare ", " that reads as
 * a real $0.
 *
 * - `visible`      the viewer is the owning CEO or an admin.
 * - `private-corp` a signed-in non-owner looking at a PRIVATE corp.
 * - `public-rival` a signed-in non-owner looking at a PUBLIC corp.
 * - `signed-out`   nobody is authenticated on this device.
 */
export type FinancialVisibilityReason = "visible" | "private-corp" | "public-rival" | "signed-out";

export interface FinancialVisibility {
  hidden: boolean;
  reason: FinancialVisibilityReason;
  /** Figures are shown only because the viewer is an admin. */
  adminView?: boolean;
}

// Extractable resource capacities for this sector's state (units/day, 24 turns).
// null = no capacity document (uncapped). 0 = deposits absent for that resource.
export type StateResources = Partial<Record<string, number>> | null;

/** Extraction prospecting yield preview inputs (sliding deposit & geology scaling). */
export interface ExtractionProspectingContext {
  storedStateResources: Partial<Record<string, number>>;
  seededStateResources: Partial<Record<string, number>>;
  rebalanceShare: number;
  econScale?: number;
  marketHeatByResource?: Partial<Record<string, number>>;
}

/**
 * Extraction only, per-resource deposit view for the sector's state.
 * `desired` is the total unconstrained output every extraction sector in the
 * state wants; `headroom` = capacity − desired (negative = oversubscribed).
 */
export interface ExtractionCapacityRow {
  resource: string;
  capacity: number;
  desired: number;
  headroom: number;
}

/** One other state with free capacity for a binding resource (the signpost). */
export interface OpportunityState {
  stateId: string;
  countryId: string;
  capacity: number;
  desired: number;
  headroom: number;
}

/**
 * Signpost data: for each resource this capacity-bound extraction sector is
 * limited by, the other states where that resource still has room to grow.
 */
export interface ResourceOpportunity {
  resource: string;
  states: OpportunityState[];
}

/**
 * Buyer-side eligibility info for purchasing a listed sector. Only present
 * when the viewer is a CEO of a different corp than the seller AND the sector
 * is currently listed for sale.
 */
export interface ForSaleInfo {
  viewerCorporationId: string;
  npcOffer?: {
    premiumPercent: number;
    priceAnchor: number;
    acceptancePercent: number;
    quotedTurn: number;
    worldEpoch?: string;
    sectorValueLocal: number;
    premiumLocal: number;
    currencyFeeLocal: number;
  };
  /** Currency code that priceInViewerCapital is denominated in */
  viewerLiquidCurrencyCode?: string | null;
  /** Asking price converted to viewer corp's home currency */
  priceInViewerCapital: number;
  conversion?: {
    terms: {
      from: string;
      to: string;
      siteId: string;
      costLocal: number;
      currency: string;
      turns: number;
    };
    name: string;
    purchaseLocal: number;
  };
  /** Viewer's available capital, normalized to ₳ for the buyer-side check */
  viewerCapitalAnchor: number;
  /** True iff buyer can complete the purchase (has sufficient funds) */
  eligible: boolean;
  /** Buyer already owns this sector type in this state, purchase becomes a merge */
  conflict: boolean;
  /** Buyer has enough liquid capital */
  hasFunds: boolean;
  /**
   * Secured loan on a pledged site, in ₳. The price pays the lender first and
   * the buyer takes on no debt; `remainingAfterSaleAnchor` stays with the seller.
   */
  securedLoan?: {
    outstandingAnchor: number;
    repaidFromPriceAnchor: number;
    remainingAfterSaleAnchor: number;
  } | null;
  /** First reason the purchase is unavailable; null when eligible */
  blockReason?:
    | "invalid_price"
    | "insufficient_funds"
    | "merge_blocked"
    | "strategy_mismatch"
    | "related_price"
    | "construction"
    | "not_ceo"
    | "actions_paused"
    | "state_controlled"
    | null;
  /** Plain-words detail for the block, when the reason carries one */
  blockDetail?: string | null;
}

// ─── Plants tier (marketSystemMode >= "plants") ──────────────────────────────
// Mirrors `SectorPlantsSection` in src/lib/corporations/queries/sectorDetailSections.ts.
// MONEY: every `*Anchor` field is ₳ on the daily basis, pass straight to
// `formatAmount` with no currency code. UNITS: output units per financial day.

export type PlantIdleCauseKey =
  | "inputs"
  | "demand"
  | "ramping"
  | "losing"
  | "held"
  | "cash"
  | "strike"
  | "disaster"
  | "policy"
  | "staffing"
  | "deposits"
  | "mothballed"
  | "other";

export interface PlantIdleCause {
  cause: PlantIdleCauseKey;
  units: number;
  /** The input that cut the run, as a label. Only for held; absent means cash held it. */
  heldInput?: string;
}

export interface PlantBuildOrderView {
  /** Index the cancel action posts back as `orderIndex`. */
  orderIndex: number;
  unitsOrdered: number;
  /** Units delivered into capacity so far (ramps up for a smooth order). */
  unitsDelivered: number;
  /** Plant quantum stamped when the order was placed; falls back to the sector's current size. */
  plantUnits?: number;
  /** True when this order ramps in per turn rather than landing all at once. */
  smooth: boolean;
  /**
   * Capacity units added on every turn of the ramp; 0 when the order lands all
   * at once or in whole-plant steps that skip turns.
   */
  unitsPerTurn: number;
  /** Next turn this order adds capacity; null once it has landed. */
  nextArrivalTurn?: number | null;
  costPaidAnchor: number;
  startTurn: number;
  onlineTurn: number;
  turnsRemaining: number;
  /** True when the shortage speed-up shortened this order's remaining window. */
  accelerated?: boolean;
  /** Completion turn this order carried before the speed-up, or null. */
  acceleratedFromTurn?: number | null;
  /** 0 to 1 share of capacity delivered so far. */
  progress: number;
  /** Set on material-gated Phase 2 build orders. */
  capexMode?: "material_v1";
  escrowAnchor?: number;
  initialEscrowAnchor?: number;
  spentOnMaterialsAnchor?: number;
  awaitingFunding?: boolean;
  bottleneckCommodity?: string | null;
  bomTotal?: Partial<Record<string, number>>;
  bomDelivered?: Partial<Record<string, number>>;
}

export interface PlantsData {
  /** Why the plan sits where it does, what next turn brings, and per-unit money (funded worlds). */
  runReport?: import("@/lib/corporations/queries/sectorRunReport").RunReport | null;
  /** Persisted whole facilities owned by this sector. */
  plantCount?: number;
  retirement?: import("@/lib/corporations/rules/plantRetirement").PlantRetirementQuote | null;
  /** The strategy the sector runs; with the lane it decides plant size. */
  strategyId?: string | null;
  capacityUnits: number | null;
  producedUnits: number | null;
  soldUnits: number | null;
  /** Daily-equivalent sales quantities from one settled turn, including offers from stock. */
  settledOffer?: {
    turn: number;
    offered: number;
    sold: number;
    ownSites: number;
    unsold: number;
  };

  /** A store's settled turn: goods bought, sold to households, markup, running costs. */
  storeLedger?: import("@/lib/stores/rules/storeLedgerView").StoreLedgerView;
  /** Reconciled stock-holding retail shelf P&L when Retail V2 is active. */
  stockStoreLedger?: import("@/lib/stores/rules/stock/liveAdapter").StockStoreLedgerView;
  /** World switch for Retail V2 (stock-holding stores and site playbooks). */
  retailV2Enabled?: boolean;
  /** Units handed free to the company's own sites; not sales and not unsold. */
  ownSiteUnits?: number | null;
  unsoldUnits: number | null;
  idleUnits: number | null;
  fillRate: number | null;
  idleCauses: PlantIdleCause[];
  /**
   * Labels of outputs that sell only in the state where they are made
   * (construction, freight, healthcare, real estate). A shortage elsewhere
   * cannot lift demand for these.
   */
  localMarketOutputs?: string[];
  mothballed: boolean;
  /** First turn autopilot may mothball this sector again after the owner restarted it. */
  autopilotHoldUntilTurn?: number;
  buildQueue: PlantBuildOrderView[];
  constructionInProgressAnchor: number;
  depreciationPerTurn: number;
  buildTurns: number;
  workers: number;
  workersDesired?: number;
  labourStaffingFactor?: number;
  unionizationPct: number;
  laborIntensity: number;
  governor: {
    active: boolean;
    startTurn: number | null;
    rampTurns: number;
    turnsRemaining: number;
    cap: number;
  };
  /**
   * Weighted expansion appetite across the output mix, including latent demand.
   * This is not a limit at which every output sells. Use measuredDemandGapUnits
   * for automatic sizing.
   */
  demandGapUnits?: number;
  /** Measured room for every output after known queues; excludes latent demand. */
  measuredDemandGapUnits?: number | null;
  buildDemand?: import("@/lib/corporations/rules/fundedBuildDemand").BuildDemandRow[];
  buildDemandTurn?: number;
  strategyBuildRoom?: Record<string, number | null>;
  /** This sector's own demand throttle bound last turn, so its room to build reads 0. */
  roomHeldByOwnIdle?: boolean;
  /** Unsold-capacity retirement status. Absent when the plant is not glutted. */
  idleRetirement?: { turns: number; graceTurns: number; retiredUnits: number };
  /** Strategy suggestion when the valuable output is oversupplied. Absent on older payloads. */
  retoolHint?: RetoolHint | null;
  currentTurn: number;
  activeCapacityPercent?: number;
  operatingLimit?: {
    billId?: string;
    /** Full sanctions between the owner's country and the host, rather than a law or licence. */
    sanctions?: boolean;
    percent: number;
    expiresTurn: number;
  };
  capacityRecovery?: { coldUpkeepFraction: number; coldUpkeepDailyAnchor: number };
  /** Names the missing input when no investment forecast could be built. */
  investmentWithheld?: import("@/lib/corporations/investment/rules").InvestmentWithheldReason;
  investment?: {
    overheadDailyAnchor: number;
    /** One turn of company running costs; null when liabilities or current costs are unknown. */
    operatingReserveAnchor?: number | null;
    /** Loans, bonds or arrears outstanding, so automatic sizing is withheld. */
    indebted?: boolean;
    taxRatePercent: number;
    freightNetCostDailyAnchor?: number;
    inventoryRevenueDailyAnchor?: number;
    bondReference?: import("@/lib/corporations/investment/rules").InvestmentBondReference | null;
  };
  buildQuote: {
    financing?: import("@/lib/banking/rules/constructionRequest").ConstructionFinanceView;
    unitPriceAnchor: number;
    expansionMultiplier?: number;
    buildPriceScaleMultiplier?: number;
    /** Price share charged for the first facility in a new market (1 = no discount). */
    foundingMultiplier?: number;
    dominanceMultiplier: number;
    /** The part of {@link dominanceMultiplier} that comes from market share alone. */
    localDominanceMultiplier?: number;
    /**
     * Commodity-level toll inputs: what the firm could make of each commodity
     * this sector produces against world demand. The dialog re-prices order
     * sizes from these with the shared ramp.
     */
    commodityToll?: {
      models: import("@/lib/corporations/rules/commodityDominanceRamp").CommodityTollModel[];
      ratioNow: number;
    };
    rateMultiplier: number;
    acumenMultiplier: number;
    techMultiplier: number;
    hostPriceMultiplier: number;
    liveBomMultiplier?: number;
    liveBomShare?: number;
    liveBomPriceIndex?: number;
    financedPerUnitAnchor?: number;
    materialPerUnitAnchor?: number;
    queuedUndeliveredUnits?: number;
    bomLines?: import("@/lib/corporations/rules/capexBom").CapexBomLine[];
    perUnitAnchor: number;
    /** C9: cross-currency transfer fee rate charged on top (0 when same currency). */
    fxSpreadRate: number;
    /** perUnitAnchor × (1 + fxSpreadRate), what a unit actually costs. */
    perUnitChargedAnchor: number;
    corpCapitalAnchor: number;
    /** Running bills and expected sales of one turn, from the last settled receipts (build warning). */
    runningBillsAnchor?: number;
    runRevenueAnchor?: number;
    maxAffordableUnits: number;
  };
  pnl: {
    /** Site accounts in anchor currency per financial day. */
    statement?: SiteStatement;
    revenueAnchor: number;
    inputsAnchor: number;
    labourAnchor: number;
    upkeepAnchor: number;
    complianceAnchor: number;
    /**
     * The policy/tech modifier stack as money, positive = credit. Optional
     * because older payloads omit it.
     */
    policyAnchor?: number;
    /** The same stack in percentage points of revenue. */
    policyPp?: number;
    otherOperatingAnchor: number;
    /**
     * `otherOperatingAnchor` split into named parts: overheads (signed, a
     * negative value is a credit), stock carrying cost, disaster and crisis
     * losses, and what none of them explain. They sum to `otherOperatingAnchor`.
     * Absent on the fallback path.
     */
    otherBreakdown?: {
      overheadAnchor: number;
      inventoryCarryAnchor: number;
      eventsAnchor: number;
      remainderAnchor: number;
      siteRunningAnchor?: number;
      overproductionMaintenanceAnchor?: number;
      productionWear?: number;
      minorInputPremiumAnchor?: number;
      inventoryWriteOffAnchor?: number;
      managementOverheadAnchor?: number;
      dominanceCostAnchor?: number;
      managementOverheadRecorded?: boolean;
    };
    internalSupplyDiscountAnchor?: number;
    internalSupplyIncomeAnchor?: number;
    /** Funded turn: sales before revenue effects, ₳ per day. */
    salesRevenueAnchor?: number;
    /** Funded turn: the revenue effects that applied, in money. Sales plus these is revenue. */
    revenueEffects?: { key: string; label: string; anchor: number }[];
    /** Funded turn: government subsidy paid beside profit, ₳ per day. */
    subsidyReceivedAnchor?: number;
    /** Funded turn: share of the monopoly charge paid to this smaller rival, ₳ per day. */
    rivalPayoutAnchor?: number;
    internalSupplyChargeAnchor?: number;
    /** Funded turn: intra-group rebate returned by this seller sector, ₳ per day. */
    groupSupplyRebatePaidAnchor?: number;
    /** Funded turn: intra-group rebate refunded to this buyer sector, ₳ per day. */
    groupSupplyRebateReceivedAnchor?: number;
    /** Free transfers: own-site deliveries at this site's ask, ₳ per day. Not booked. */
    ownSiteMemoAnchor?: number;
    freightCostAnchor?: number;
    freightIncomeAnchor?: number;
    growthAndBuildAnchor: number;
    profitAnchor: number;
    financialEventsAnchor: number;
    avgSalePriceAnchor: number | null;
    profitPerUnitAnchor: number | null;
  };
  /**
   * The modifiers behind `pnl.policyAnchor`, already in money and summing to it
   * exactly. Empty or absent when there is no stack to explain.
   */
  policyStack?: { key: string; label: string; pp: number; anchor: number }[];
  /**
   * Three-number headline (see SectorPlantsSection.truth in the query layer).
   * Optional because payloads predating the field omit it.
   */
  truth?: {
    soldFraction: number | null;
    soldByCommodity: { commodity: string; fraction: number }[];
    /**
     * Share of offered output no freight network could place. Separates a
     * delivery failure from a demand failure, which call for opposite
     * responses. Optional for payloads predating it; absent reads as 0. Null
     * for a plant with a funded sale record.
     */
    deliveryLimitedFraction?: number | null;
    /** Cargo class behind the delivery-limited output leg. */
    deliveryLimitedFreightClass?: "bulk" | "special" | "grid" | null;
    /** Funded settlement or legacy market estimate; absent on older payloads. */
    salesBasis?: "settlement" | "estimate";
    /** Legacy consecutive turns under half fill; null for a plant with a funded sale record. */
    lowFillTurns?: number | null;
    /** The not-selling warning to show, or null. Absent on older payloads. */
    strandedWarning?: import("@/lib/corporations/rules/strandedWarning").StrandedWarning | null;
    /** Opt-in to sell to outside buyers before the company's own plants. */
    sellOutsideFirst?: boolean;
    /** Unsold-output inventory (§6); optional for payloads predating it. */
    inventory?: {
      stockpileUnsold: boolean;
      runFullToStockpile?: boolean;
      hasStorableOutput?: boolean;
      heldUnits: number;
      heldValueAnchor: number;
      byCommodity: { commodity: string; units: number }[];
      drainedUnits: number;
      spoiledUnits: number;
    };
    /** Realized revenue per unit PRODUCED, unsold units included at zero. */
    receivedPerUnitAnchor: number | null;
    /** Full operating cost spread over every unit produced. */
    costPerUnitAnchor: number | null;
    /** Realized profit over the cost of everything produced, percent. */
    fillAdjustedMarginPct: number | null;
    breakEven: {
      status: "profitable_now" | "turns" | "not_at_current_fills";
      turns: number | null;
    };
  };
}
