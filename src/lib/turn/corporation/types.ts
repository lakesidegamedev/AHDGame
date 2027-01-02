import type { ObjectId, AnyBulkWriteOperation } from "mongodb";
import type {
  Corporation,
  CorporateSector,
  FederalBudget,
  Bond,
  Tariff,
  Subsidy,
} from "@/lib/db/types";
import type { CommodityType, ExtractableResource } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import type { StateSectorSpecialization } from "@/lib/constants/corporations";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CrossCorpStockHolding } from "@/lib/corporations/portfolioAnchorValuation";
import type { FtaCoverage } from "@/lib/tariffs/ftaOverrides";
import type { ManufacturingProductProject } from "@/lib/products/manufacturingProject";
import type { MediaProductProject } from "@/lib/products/mediaProduct";
import type { CorporateOperatingLimit } from "@/lib/corporations/rules/corporateOperatingLimits";

/**
 * All data pre-fetched from the DB and converted into lookup structures.
 * Built once per turn by buildCorporationLookups, consumed by processSectors
 * and other phases — avoids redundant DB reads.
 */
export interface CorporationLookups {
  operatingLimitsBySite?: ReadonlyMap<string, CorporateOperatingLimit>;
  /** Originating reset preset selects the qualified input baskets. */
  preset?: string;
  stockHoldingTaxStartTurn?: number;
  /** See GameState.passThroughOwnerTaxStartTurn. */
  passThroughOwnerTaxStartTurn?: number;
  /** National top personal income tax rate (percent) by country. */
  personalTopIncomeTaxRateByCountry?: Map<string, number>;
  /** Small Business Tax Relief Act federal tax reduction (%) by country (0..50). */
  smallBusinessRanks?: Map<string, import("@/lib/mechanicalLaws/rules").SmallBusinessRank>;
  smallBusinessTaxReductionPctByCountry?: Map<string, number>;
  /** State top personal income tax rate (percent) by state id. */
  personalTopIncomeTaxRateByState?: Map<string, number>;
  /** See GameState.nppCeoPayStartTurn. */
  nppCeoPayStartTurn?: number;
  hardwareInputReliefStartTurn?: number;
  corporations: Corporation[];
  sectorsByCorp: Map<string, CorporateSector[]>;
  /** Countries whose NPP-run corps follow NPP engine 6 (autonomy v6). */
  engineSixCountries?: ReadonlySet<string>;
  productLinesV2Enabled?: boolean;
  productSectorQualityById?: Map<string, number>;
  /** Active v2 manufacturing projects, empty and unread while productLinesV2 is off. */
  manufacturingProductByCorpId?: Map<string, ManufacturingProductProject>;
  /** Active media title projects, empty and unread while media product slates are off. */
  mediaProductSlatesEnabled?: boolean;
  mediaProductProjectsByCorpId?: Map<string, MediaProductProject[]>;
  mediaProductProjectsBySectorId?: Map<string, MediaProductProject[]>;
  mediaProductDevelopmentByCorpId?: Map<string, MediaProductProject>;
  mediaProductQualityBySectorId?: Map<string, number>;
  mediaProductLoyaltyBonusBySectorId?: Map<string, number>;
  /** Revenue multiplier per sector from released product ventures whose lift is running. */
  productVentureBoostBySectorId?: Map<string, number>;
  corpById: Map<string, Corporation>;
  /** Two-axis electorate lean, projected only while mediaEditorialEnabled is true. */
  editorialAudienceLeanByState?: Map<string, { economic: number; social: number }>;
  /**
   * Corporate-presence suppression from TOTAL embargoes. A full "all commodities,
   * block" embargo by country S against country T means T-national corporations
   * may not operate in S: their sectors physically located in S are suspended
   * (revenue frozen, no income) while the embargo is active. Keys are
   * `"${operatingCountryId}|${corpNationalityId}"`. Absent ⇒ no suppression.
   */
  corporateEmbargoSuppression?: Set<string>;
  /**
   * Trade-exposure embargo model. When true, a suppressed foreign sector loses
   * only its export-exposed revenue (domestic host sales continue) instead of a
   * total mothball. Default false.
   */
  embargoTradeExposureEnabled?: boolean;
  /**
   * Per-corp player-CEO Business Acumen stat, keyed by corp id. Feeds the
   * growth-cost discount and prime-rate dampening in `calculateDailyGrowthCost` —
   * a skilled CEO grows more cheaply and shrugs off high rates. Absent entries
   * (NPP / imperial / vacant CEO, or unmigrated character) are treated as neutral.
   */
  ceoBusinessAcumenByCorpId: Map<string, number>;
  bondsByCorpId: Map<string, Bond[]>;
  /** Corporate bonds held by each corporation (holder corp id → positions). */
  bondsHeldByCorpId: Map<string, { bond: Bond; units: number }[]>;
  /**
   * Coupon cash actually received last turn per corporation, in anchor units.
   * Populated only when the treasury cash ledger is enabled; callers fall back
   * to the accrued coupon entitlement when absent.
   */
  settledBondCouponIncomeAnchorByCorpId?: Map<string, number>;
  /**
   * Mark-to-market portfolio per corp (₳ anchor): held bonds, stock in other corps,
   * IMF facility receivable principal. Matches balance sheet components used on GET
   * /api/corporations/[id] so share price tracks holding-company assets.
   */
  portfolioAnchorValueByCorpId: Map<string, number>;
  /** Bonds + IMF receivable only (₳ anchor) — excludes cross-corp stock for iterative pricing. */
  bondAndImfPortfolioAnchorByCorpId: Map<string, number>;
  /**
   * Sum of `totalIssued` for each corp's active (non-defaulted) corporate bonds.
   * Subtracted from balance-sheet equity in the share-price formula so issuing
   * a bond is neutral on share price (cash inflow offset by debt liability).
   * Natcorps excluded: their bond interest is government-subsidized
   * (`perTurnBondDragOnNetIncome = 0`) and the principal is sovereign-backed,
   * so subtracting principal while waiving interest would be inconsistent.
   */
  issuedBondDebtByCorpId: Map<string, number>;
  /** Corp-to-corp equity stakes (holder → list of issuers). */
  crossCorpStockHoldingsByHolderCorpId: Map<string, CrossCorpStockHolding[]>;
  primeRateByCountry: Map<string, number>;
  /** EMA of prime rate for the share-price discount only (see centralBank.ts COC_SMOOTHING_TURNS). */
  primeRateSmoothedByCountry: Map<string, number>;
  // Macro modifiers derived from federal budgets
  macroInflationByCountry: Map<string, number>;
  /** Per-country investor confidence (spec §12.4 feed 1). Absent ⇒ baseline. */
  investorConfidenceByCountry: Map<string, number>;
  /** Per-country State Ownership Concentration Index (SOCI, 0–100). Absent ⇒ 0.
   *  Optional — consumers use `?.get` and treat absence as 0 (no escalation). */
  stateOwnershipConcentrationByCountry?: Map<string, number>;
  /** §6.2 (P7b): per-country LAGGED economic model, for the corp alignment margin modifier.
   *  Optional — consumers use `?.get` and treat absence as no alignment (parity). */
  economicModelByCountry?: Map<string, import("@/lib/constants/economicModels").EconomicModelState>;
  macroDebtToGdpByCountry: Map<string, number>;
  macroDeficitByCountry: Map<string, number>;
  /**
   * Per-corp sector margin penalty contribution from sovereign defaults
   * (local + global contagion layers). Built once per turn from the set of
   * countries currently in `recovering` state. See sovereign-default design
   * Section 5.3.
   */
  sovereignDefaultMarginByCorpId: Map<string, number>;
  // State-level margin modifiers derived from stateMetrics
  stateMetricsByState?: Map<string, import("@/lib/db/types").StateMetrics>;
  /** Annual state healthcare budget spending (native currency), keyed by stateId. */
  stateHealthcareSpendingByState?: Map<string, number>;
  /** Annual state welfare / social / direct-payment spending (native currency), keyed by stateId. */
  stateWelfareSpendingByState?: Map<string, number>;
  /** Annual state transportation / infrastructure spending (native currency), keyed by stateId. */
  stateTransportSpendingByState?: Map<string, number>;
  /** State low/middle/high population income shares (from StateBudget.incomeTaxShares), keyed by stateId. */
  stateIncomeSharesByState?: Map<string, import("@/lib/budget/rules/incomeTaxTiers").IncomeShares>;
  /** State population (people), keyed by stateId. */
  statePopulationByState?: Map<string, number>;
  /**
   * Per-turn scheduled public-float bond coupon split (native currency) derived
   * from active non-defaulted bonds, separating corporate vs. sovereign float
   * coupon inflows in `bondMarketPools`.
   */
  scheduledFloatBondCouponsByCurrency?: Map<
    string,
    { corporateLocal: number; sovereignLocal: number }
  >;
  /** How far research money goes, by home country (rules/researchClimate). */
  researchClimateByCountry?: Map<string, number>;
  /**
   * SP4 §4a: per-region political margin overlays for LAW_COUNTRY_IDS regions
   * (marginAdapter.buildPoliticalBaseModifiers over each politicalMetrics doc).
   * Absent for non-playable regions.
   */
  politicalBaseModifiersByState?: Map<string, Map<string, { modifier: number; rawValue: number }>>;
  /**
   * SP4: raw political boards per playable region — feeds the raw-value reads
   * demolition removed from stateMetrics (workforce skill for worker counts,
   * SOE governance inputs). Absent for non-playable regions.
   */
  politicalBoardByState?: Map<
    string,
    Record<import("@/lib/politicalMetrics/types").PoliticalMetricId, number>
  >;
  unemploymentByState: Map<string, number>;
  gridReliabilityByState: Map<string, number>;
  corruptionByState: Map<string, number>;
  workforceSkillByState: Map<string, number>;
  rawWorkforceSkillByState: Map<string, number>;
  /**
   * Phase 2: prior-turn labour market tightness per state (desired corporate
   * headcount over civilian labour force). Absent for states the metric engine
   * has no labour force reading for, and on the first turn after this shipped;
   * both cases mean no rationing, which is the pre-phase-2 behaviour.
   */
  labourTightnessByState: Map<string, number>;
  /** Prior-turn desired-worker-weighted wage bid for each state. */
  labourDemandWageIndexByState?: Map<string, number>;
  /** Modeled corporate economy share of macro GDP per country when sliding rebalance is active. */
  econScaleByCountry?: Map<string, number>;
  /** Sliding worker demand scale per country (`<= 1`) when sliding rebalance is active. */
  econWorkerScaleByCountry?: Map<string, number>;
  crimeRateByState: Map<string, number>;
  broadbandByState: Map<string, number>;
  roadConditionByState: Map<string, number>;
  carbonEmissionsByState: Map<string, number>;
  costOfLivingByState: Map<string, number>;
  // Commodity supply/demand data for margin calculation
  globalCommodityBalances: Map<CommodityType, { supply: number; demand: number }>;
  /** Price rows that contain a prior turn's real supply ledger (turn > 0). */
  initializedLaggedBooks?: ReadonlySet<CommodityType>;
  /**
   * Lagged state delivery availability from active freight settlement.  Only
   * physical commodities with a resolved route are present; all others retain
   * the global throughput fallback.
   */
  stateInputAvailabilityByState: Map<string, Map<CommodityType, number>>;
  /**
   * Lagged price-over-base ratio per state, the state twin of
   * `reachablePriceRatioByCountry`. Feeds the price-realization leg for
   * state-scoped commodities, so a seller in a locally short
   * state realizes that state's scarcity price rather than the national one.
   * Sparse: falls back to the group/world ratio.
   */
  statePriceRatioByState?: Map<string, Map<CommodityType, number>>;
  /**
   * Lagged share of a state's own production that active freight settlement
   * managed to PLACE (placed / supply, clamped 0..1), the sell-side mirror of
   * `stateInputAvailabilityByState`. Sparse and optional: absent state,
   * commodity or map means no measured limit, i.e. a ratio of 1. Empty
   * whenever freight settlement is not active.
   */
  statePlacementRatioByState?: Map<string, Map<CommodityType, number>>;
  /**
   * Lagged share of a state's own production that was produced, wanted, and
   * still could not reach a buyer (delivery-limited / supply, clamped 0..1).
   * A subset of `1 - statePlacementRatioByState`: the remainder of what went
   * unplaced is glut. Player-facing telemetry only, never an offer cap.
   */
  stateDeliveryLimitedRatioByState?: Map<string, Map<CommodityType, number>>;
  /**
   * Corporation id -> state id -> commodity -> share of that corporation's own
   * output wanted and not delivered. Drives the sector figure; the state ratio
   * above keeps driving offers and revenue placement.
   */
  ownerDeliveryLimitedRatioByCorp?: Map<string, Map<string, Map<CommodityType, number>>>;
  /**
   * Lagged global price / base price per commodity (prior turn's computed
   * price). Read by the price-realization multiplier when
   * marketSystemMode >= "realization"; always built (cheap), inert otherwise.
   */
  priceRatioByCommodity: Map<CommodityType, number>;
  /**
   * Lagged per-country reachable-market price ratios (price / base), from
   * `commodityPrices.reachablePrices`. Partition worlds only; sparse. Feeds
   * clearing's per-group price-realization leg — absent entries fall back to
   * the worldwide `priceRatioByCommodity`.
   */
  reachablePriceRatioByCountry?: Map<string, Map<CommodityType, number>>;
  /**
   * Flat margin charge (pp) applied to every sector's modifier stack. Set from
   * SECTOR_MARGIN_LEVEL_TRIM_PP by buildCorporationLookups; absent (0) in
   * fixtures that build their own lookups.
   */
  marginLevelTrimPp?: number;
  /**
   * Management overhead (positive pp) per corporation id, from its total plant
   * count and gameConfig.managementOverheadPpPerDoubling. Absent = none.
   */
  managementOverheadPpByCorpId?: Map<string, number>;
  /**
   * Single-industry running cost discount per private corporation id
   * when gameConfig.conglomerateScopeStage >= 1. Applied outside SIZE_COST_CAP_PP.
   */
  conglomerateScopeByCorpId?: Map<
    string,
    import("@/lib/stores/rules/stock/conglomerateScope").ConglomerateScopeEffect
  >;
  /** Sprawl slots per corporation id: each site counts by its size, at least 0.20 and at most 1. */
  corpSectorSprawlWeightByCorpId?: Map<string, number>;
  /** gameConfig.fundedOverheadStage; absent = on (1), 0 = off. */
  fundedOverheadStage?: number;
  /** gameConfig.fundedHeadcountStage; absent = off. */
  fundedHeadcountStage?: number;
  /** gameConfig.fundedValuationStage; absent = off. */
  fundedValuationStage?: number;
  /**
   * gameConfig.honestBalanceSheetsStage and, from stage 1, each corporation's
   * outstanding bank construction-loan principal in anchor units. Absent = off.
   */
  honestBalanceSheetsStage?: number;
  corporateLoanDebtByCorpId?: Map<string, number>;
  /** Scheduled bank-loan interest due this turn, per borrowing corporation, in ₳ (tax deductible & net-income drag). */
  corporateLoanInterestAnchorByCorpId?: Map<string, number>;
  /** Scheduled bank-loan total payment (interest + principal) due this turn, per corp, in ₳ (reserved before dividends). */
  corporateLoanPaymentAnchorByCorpId?: Map<string, number>;
  /** Control-group root per corporation for the dumping guard; null/absent = per corporation. */
  dumpingGuardRootByCorpId?: Map<string, string> | null;
  /**
   * State-owned corporations' overhead and sprawl (gameConfig.soeSizeCostScale),
   * keyed by corporation id from their country's totals. Absent = SOEs exempt.
   */
  soeSizeCostByCorpId?: Map<string, import("@/lib/corporations/rules/soeSizeCost").SoeSizeCost>;
  /**
   * Running dominance cost (gameConfig.dominanceRunningCostScale): the scale and
   * each sector's control-group shares. Absent = off.
   */
  /**
   * Funded revenue effects (gameConfig.fundedRevenueEffects), monopoly charge
   * (fundedMonopolyCharge) and dominance cost (fundedDominanceCost). Absent = on.
   */
  /** The funded market charges import tariffs itself (producerTariffStage >= 1). */
  fundedTariffs?: boolean;
  revenueEffects?: { enabled: boolean; monopolyCharge: boolean; dominanceCost: boolean };
  /** Enacted mechanical law levels by country, pre-loaded once per turn. */
  mechanicalLawLevelsByCountry?: ReadonlyMap<
    CountryId,
    import("@/lib/mechanicalLaws/levels").MechanicalLawLevels
  >;
  /** Strength of the monopoly charge under each country's competition law. Absent means 1. */
  monopolyChargeScaleByCountry?: ReadonlyMap<string, number>;
  /** Aggregated per-country mechanical law levers from federalBudgets.lawLevers. */
  lawLeversByCountry?: ReadonlyMap<
    string,
    import("@/lib/resetLegislation/rules/lawLevers").LawLevers
  >;
  /** Aggregated per-state mechanical law levers from stateBudgets.lawLevers. */
  lawLeversByState?: ReadonlyMap<
    string,
    import("@/lib/resetLegislation/rules/lawLevers").LawLevers
  >;
  /** Per-state statutory minimum-wage Kaitz ratio from state L04 lever or override. */
  minWageRatioByState?: ReadonlyMap<string, number>;
  /** Per-state labor-relations bias (-50..+50) from state L58 lever or StateBudget.unionLawBias. */
  unionLawBiasByState?: ReadonlyMap<string, number>;
  /** Per-state v2 reset metric observations used by consumer demand rules (coverage, housing, crime). */
  resetMetricConsumerSignalsByState?: ReadonlyMap<
    string,
    import("@/lib/market/producerMarket/rules/minimumWageDemandRules").ResetMetricConsumerSignals
  >;
  dominanceRunningCost?: {
    scale: number;
    localShareBySectorId: Map<string, number>;
    nationalShareBySectorId: Map<string, number>;
  } | null;
  /** Per-turn zero-sum monopoly-to-challenger distributed cost pool keyed by sectorId. */
  sectorRedistribution?: {
    surchargeBySectorId: Map<string, number>;
    creditBySectorId: Map<string, number>;
    /** Keeps the portfolio rule from adding book value across all companies. */
    bookCenter?: number;
  };
  /**
   * gameConfig.strengthUpkeepStage (see corporations/strengthUpkeep). Absent
   * or 0 = strength upkeep off.
   */
  strengthUpkeepStage?: number;
  supplyGroupMembership?: ReturnType<typeof import("./groupSupplyTurn").supplyGroupSnapshot>;
  formalizedGroupMembership?: import("@/lib/corporations/groups/groupMembership").GroupMembership;
  /**
   * World starting year and `gameConfig.legacyTechMode`, read once per turn.
   * Together they say how pre-start-decade tech counts (see
   * `legacyTechContextFromLookups`). Absent mode = "off".
   */
  legacyTechStartingYear?: number;
  legacyTechMode?: "baseline" | "off";
  /**
   * World price ratios overlaid with each country's reachable ratios, then
   * capped at the world ratio per commodity (`min(world, reachable)` via
   * `capInputPriceRatioAtWorld`). Cheap local inputs still win; expensive
   * reachable books cannot bill above world. Consumed by the physical input
   * bill (`computeInputsCost`); world map is the fallback for countries
   * without a book.
   */
  reachableInputPriceRatiosByCountry?: Map<string, Map<CommodityType, number>>;
  /**
   * Money wiring (interstate-logistics plan step 5, phase A): per state, per
   * commodity, last turn's landed-price premium per unit (₳) for out-of-state
   * sourcing, read from the prior sourcingNetworkLoad doc. Empty when
   * `interstateMoneyWiringEnabled` is off or no doc exists yet - computeInputsCost
   * treats an absent/empty lookup as "no premium", matching pre-money-wiring
   * behavior exactly.
   */
  landedPremiumByState?: Map<string, Map<CommodityType, number>>;
  /**
   * Canonical freight billing v1 (issue #897): per destination state, per
   * commodity, LAST turn's shipping money buyers there owe for accepted
   * domestic hauls, read from the prior sourcingNetworkLoad doc. Empty when
   * `canonicalFreightBillingEnabled` is off or no doc carries the fields yet,
   * in which case the corporation turn computes and writes nothing.
   */
  freightChargesByDestState?: Map<string, Map<CommodityType, number>>;
  /** Full buyer demand from the same sourcing snapshot as freight charges. */
  freightDemandByDestState?: Map<string, Map<CommodityType, number>>;
  /** Destination unit prices (₳) used to bound each sector's freight bill by goods value. */
  freightUnitPriceByDestState?: Map<string, Map<CommodityType, number>>;
  /** Full freight supply from the same sourcing snapshot as haul revenue. */
  freightSupplyByOriginState?: Map<string, number>;
  ownRouteDeliveredByKey?: Map<string, number>;
  ownRouteFreightByCorp?: Map<string, Map<string, Map<CommodityType, number>>>;
  ownRouteGroupMembersByRoot?: Map<string, Set<string>>;
  /**
   * The transfer's other half: per origin state, LAST turn's haul revenue its
   * freight network earned. Same gate and source as
   * `freightChargesByDestState`.
   */
  freightHaulRevenueByOriginState?: Map<string, number>;
  nationalCommodityBalancesByCountry: Map<
    string,
    Map<CommodityType, { supply: number; demand: number }>
  >;
  /**
   * Market partition (era worlds only, null on modern worlds): per-country
   * reachable clearing books — supply = the country's lagged national supply,
   * demand = domestic demand net of import competition plus the exports the
   * trade graph (embargoes/tariffs/caps) lets the country place abroad. When
   * present, the clearing pass runs one book per seller home country instead
   * of a single worldwide book. See market/tradePartition.ts.
   */
  /**
   * The trade matrix this turn's books were built from: route openness and the
   * importer's tariff multiplier. Read by the producer-market shadow so it uses
   * exactly the routes and tariffs the live trade step uses.
   */
  tradeRoutes?: {
    affinityFor: (commodity: CommodityType, exporter: CountryId, importer: CountryId) => number;
    importCostMultiplierFor: (
      commodity: CommodityType,
      exporter: CountryId,
      importer: CountryId
    ) => number;
  } | null;
  countryClearingBooks: Map<
    CountryId,
    Map<CommodityType, { supply: number; demand: number }>
  > | null;
  /**
   * Foreign demand nobody serves that each country's producers could win, per
   * commodity, from the latest trade snapshot's reachable books
   * (`unmetForeignDemand`). An exporter's clearing book pins demand to supply,
   * so without this term the demand throttle reads no room for an exporter
   * whose foreign buyers are still short. Empty before the first trade turn.
   */
  unmetForeignDemandByCountry?: Map<string, Map<CommodityType, number>>;
  rawStateBalances: Map<string, Map<CommodityType, { supply: number; demand: number }>>;
  /** Per-country export intensity ∈ [0,1] per commodity (from the latest trade
   *  snapshot) — fraction of the country's surplus that cleared abroad. Feeds
   *  the export-reward margin premium. Empty before the first trade turn. */
  exportIntensityByCountry: Map<string, Map<CommodityType, number>>;
  sectorPresenceKeys: Set<string>;
  // Trade policy
  allTariffs: Tariff[];
  /** Active free-trade agreement country pairs ("A|B", sorted). Tariff lookups
   * short-circuit to 0 when a pair is present — see ftaOverrides.ts. */
  activeFtaPairs: ReadonlySet<string>;
  /** Per-layer FTA coverage shares used by getDomesticTariffMalus and
   *  getTariffBlendWeights. Pre-computed once per turn in buildLookups. */
  ftaCoverage: FtaCoverage;
  activeSubsidies: Subsidy[];
  // Kept here so the orchestrator can write tax base updates without a second fetch
  federalBudgets: FederalBudget[];
  // Corporate tax rates by country for per-sector federal tax (domestic vs foreign corp).
  // Domestic = corp.countryId === sector.countryId; foreign = everything else.
  domesticCorpTaxRateByCountry: Map<string, number>;
  foreignCorpTaxRateByCountry: Map<string, number>;
  /** Universal corporate tax rates (excise, carbon, windfall, digital, stamp, bank levy) by country. */
  universalTaxRatesByCountry?: Map<
    string,
    import("@/lib/budget/rules/corporateUniversalTaxes").CorporateUniversalTaxRates
  >;
  // Corporate tax rates by state for per-sector state tax (domestic vs foreign corp).
  domesticStateCorpTaxRateByState: Map<string, number>;
  foreignStateCorpTaxRateByState: Map<string, number>;
  // FX rates (local per 1 ₳ internal unit). Used by share-price to bring ₳-denominated
  // income/NPV into the same currency as corp.liquidCapital (migrated to local on forex enable).
  exchangeRatesByCurrency: Map<CurrencyCode, number>;
  observedExchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>;
  // stateId → countryId. Used to convert per-state income contributions into the correct
  // local currency before blending into state budget tax bases (Gap C fix).
  stateCountryMap: Map<string, string>;
  /** Discount on active facility costs in the smallest regional markets. */
  smallMarketRunningCostDiscountByState?: Map<string, number>;
  // stateId → resource capacities. Absence (.get() === undefined) means the
  // state has no capacity doc = uncapped (legacy/pre-migration). Used by
  // extraction sector processing to zero out supply contributions for
  // resources the state has none of, and by R&D innovation to target states
  // that actually track capacity.
  stateResourceCapacityByState: Map<string, Partial<Record<ExtractableResource, number>>>;
  /**
   * Turn the no-buyer extraction phase-out started (gameConfig stamp), set by
   * the corporation turn after the lookup build. Absent = no phase-out, which
   * is what every read-only caller of the lookups gets.
   */
  extractionNoBuyerPhaseOutStartTurn?: number;
  /** Turn the revenue-follows-placement phase-in started (gameConfig stamp). */
  placementRevenuePhaseStartTurn?: number;
  /** countryId → this turn's recession capacity factor (absent = 1). See countryRecession.ts. */
  recessionCapacityFactorByCountry?: Map<string, number>;
  /** gameConfig.wholePlantsStage on: capacity is kept to whole plants (corporations/wholePlants). */
  wholePlantsOn?: boolean;
  /** gameConfig.consumerInflationExpectationsEnabled on: adaptive consumer expectations drive demand. */
  consumerInflationExpectationsEnabled?: boolean;
  /**
   * gameState.buildDeliverySettledTurn, set by the corporation turn after the
   * lookup build: the last turn this world's builds were delivered. Absent on
   * read-only callers of the lookups.
   */
  worldBuildsSettledTurn?: number;
  /**
   * sectorId → revenue-weighted extraction capacity utilization (0..1) and the
   * most-binding resource, derived from computeExtractionCapacityMultipliers.
   * Drives the capacity revenue haircut in processSectors. Computed here (not in
   * commodityPriceTurn, which runs after the corp phase) so it is available
   * while sector income is calculated. Empty when there are no extraction
   * sectors; a missing entry means unconstrained (utilization 1).
   */
  extractionCapacityUtilBySector: Map<
    string,
    {
      utilization: number;
      bindingResource: ExtractableResource | null;
      /**
       * Share of the sector's available-resource output the deposits grant
       * (1 when the deposit quantity does not bind). Absent falls back to
       * `utilization`, which also charges for resources the state lacks.
       */
      grantedShare?: number;
    }
  >;
  /**
   * sectorId → market-share percent (0–100) within its (state, sectorType).
   * Drives the dominance multiplier applied in `calculateDailyGrowthCost`.
   * Sectors missing from the map (e.g. orphaned by missing state doc) skip
   * the dominance penalty rather than charging an extreme cost on bad data.
   */
  marketShareBySectorId: Map<string, number>;
  /**
   * sectorId -> the owning corp's NATIONAL share of its (countryId, sectorType),
   * summed across every state. Dominance tolls charge on max(local, national) so
   * a champion cannot dodge antitrust by spreading thin across regions. Optional:
   * absent (older fixtures / callers) reduces the toll to the local share alone.
   */
  nationalDominanceShareBySectorId?: Map<string, number>;
  /** stateId -> primary/secondary sector margin specialization. */
  stateSectorSpecializationByState: Map<string, StateSectorSpecialization>;
  /** Active auto-disaster decay margin effects, indexed by affected stateId. */
  activeDisasterEffectsByState: Map<
    string,
    import("@/lib/crises/disasterMarginPenalty").DisasterEffectEntry[]
  >;
  /**
   * stateId -> household energy demand multiplier from climate heat (worlds
   * with broader climate effects only). Absent or missing state reads as 1.
   */
  climateEnergyDemandByState?: Map<string, number>;
  /**
   * Energy transition inputs (same opt-in as broader climate effects): the
   * world's starting year for opening plant vintages, each country's climate
   * law levels and the clean share of its power fleet. Absent elsewhere.
   */
  energyTransition?: {
    startingYear: number;
    policyByCountry: Map<string, import("@/lib/energyTransition/rules").TransitionPolicy>;
    cleanShareByCountry: Map<string, number>;
  };
  /**
   * 2027 world: each country's enacted automation laws (levies, subsidies,
   * compacts) that price automation and labour. Absent elsewhere.
   */
  automationPolicyByCountry?: Map<string, import("@/lib/automationPolicy/rules").AutomationPolicy>;
  /** Named regional conditions (approval modifiers) stacked into sector margins. */
  regionalConditionMarginByState?: Map<string, number>;
  /** Live era year — gates inactive metric margin signals. */
  eraYear?: number | null;
  /**
   * The world's era unit-basis scale (`getEraUnitScale(preset)`): 1 for modern
   * worlds, ~70 for 1953. Every ₳↔capacity-unit conversion in the turn MUST use
   * this one value — mixing scaled and unscaled conversions drifts the stored
   * (revenue, units) pairs by the era ratio.
   */
  eraUnitScale: number;
}

/**
 * Per-turn SOE treasury-backing reconciliation (₳ anchor). Persisted to
 * `corporationHistory.soeBacking` (re-denominated to the corp's currency) so
 * charts and forensics can distinguish treasury-covered operating loss from
 * the non-coverable residual. `cipHeldAnchor` only names the residual —
 * capital construction never enters cover math.
 */
export interface SoeBackingSnapshot {
  /** Total negative-liquidCapital hole at backing time. */
  shortfallAnchor: number;
  /** This turn's operating loss (positive = loss). */
  realizedLossAnchor: number;
  /** `snapshot` = this turn's realized snapshot; `estimate` = margin fallback. */
  realizedSource: "snapshot" | "estimate";
  /** What the treasury paid. */
  coveredAnchor: number;
  /** Outstanding construction-in-progress held off-cover. Explains the residual. */
  cipHeldAnchor: number;
  /** `shortfallAnchor − coveredAnchor`. */
  residualAnchor: number;
}

/** Named type for the anonymous snapshot object that was inline in the original function. */
export interface CorpSnapshot {
  corpId: ObjectId;
  /** CEO salary this company paid this turn, as credited to the recipient. */
  ceoSalaryPaid?: { recipientKey: string; currency: CurrencyCode; amount: number };
  revenue: number;
  totalCosts: number;
  /**
   * Stores' goods resold (₳/turn). The history records revenue at the full
   * value of goods sold, so this is added to revenue and, as cost of goods, to
   * costs; `revenue` and `totalCosts` here stay economic.
   */
  storeGoods?: number;
  /** Where `totalCosts` went (₳/turn); the parts sum to the total. */
  costBreakdown?: import("@/lib/corporations/rules/costBreakdown").CostBreakdown;
  /** Workers across the company's sectors this turn. */
  headcount?: number;
  /** Pre-tax operating income minus overhead, before bond flows and dividends (₳/turn). */
  incomePreDividends: number;
  income: number;
  settledImfInterestPaid?: number;
  settledImfInterestReceived?: number;
  settledImfPrincipalPaid?: number;
  settledImfPrincipalReceived?: number;
  imfSettlementUnavailable?: boolean;
  /** Net operating cash delta in the corporation's liquid currency for this turn. */
  operatingCashIncomeLocal?: number;
  /** Maximum native-currency protected reserve draw for current eligible operating loss. */
  protectedOperatingLossLimitLocal?: number;
  operatingReserveBalanceLocal?: number;
  operatingCashLedgerOwnedBySettlement?: boolean;
  /** Net advertising adjustment already applied by the corporate cash bulk write. */
  operatingCashAdjustmentLocal?: number;
  deferredProducerDistributions?: {
    walletId: string;
    worldEpoch: string;
    amountAnchor: number;
    currency: CurrencyCode;
    localPerAnchor: number;
  }[];
  /** gameConfig.nppDividendAfterTaxStage >= 1: the deferred distribution is paid after tax. */
  distributionAfterTax?: boolean;
  /**
   * Funded producer turn: producer profit the settlement already moved as cash
   * and witnessed in its own ledger entry (anchor). The legacy cash witness
   * excludes it. Absent on legacy turns.
   */
  settledProducerProfitAnchor?: number;
  /** Currency used by the operating cash writer above. */
  operatingCashCurrency?: CurrencyCode;
  /** Per-country federal tax withholding in anchor units, frozen with this snapshot. */
  federalTaxByCountryAnchor?: Map<string, number>;
  /** Corporation cash currency units per anchor, used to freeze source-side value. */
  operatingCashLocalPerAnchor?: number;
  /** Coupon income earned as a bond holder this turn (₳/turn). */
  perTurnBondCouponIncome: number;
  /** Gross bond coupon expense on issued bonds this turn (₳/turn). */
  perTurnBondInterestExpense: number;
  /** Bond interest expense this turn — zero for national enterprises (₳/turn). */
  perTurnBondDragOnNetIncome: number;
  /** Conversion fee skimmed from foreign operating income this turn (₳). */
  sectorFxSpreadAnchor?: number;
  /** liquidCapital normalized to ₳ at turn start plus per-turn `income` (also ₳). Used for iterative cross-holding pricing. */
  liquidCapitalAnchorAfterIncome: number;
  /** Total dividend paid to all shareholders this turn. */
  dividendPaidPerTurn: number;
  federalTaxPaid: number;
  stateTaxPaid: number;
  /** Per-country federal tax paid (₳/turn). Empty map for single-country corps. */
  taxPaidByCountry: Map<string, number>;
  /** Per-state/region state tax paid (₳/turn). Empty map for single-state corps. */
  taxPaidByState: Map<string, number>;
  /** Domestic/foreign split of taxPaidByCountry — same sum, split by corp.countryId === s.countryId. */
  taxPaidByCountryDomestic: Map<string, number>;
  taxPaidByCountryForeign: Map<string, number>;
  /** Domestic/foreign split of taxPaidByState. */
  taxPaidByStateDomestic: Map<string, number>;
  taxPaidByStateForeign: Map<string, number>;
  marketingStrength: number;
  logisticsStrength: number;
  rdScore: number;
  dividendRate: number;
  liquidCapital: number;
  /**
   * SOE treasury-backing reconciliation for this turn (₳ anchor). Set by the
   * backing fold before history persistence; absent on private corps and on
   * SOEs with no shortfall. Older snapshots lack this field.
   */
  soeBacking?: SoeBackingSnapshot;
  /** Local-currency amount swept treasury → escrow this turn (0 unless escrow mode). */
  escrowFundingMove: number;
  /** Escrow balance after this turn's funding sweep, local currency. */
  escrowBalanceAfter: number;
  actualSharePrice: number;
  totalShares: number;
  sectorNPV: number;
  /** Per-sector-type and state share-eligible revenue (₳) for market-share history. */
  sectorRevenueByTypeState?: Array<{
    sectorType: string;
    stateId: string;
    revenueAnchor: number;
  }>;
  /**
   * Funded valuation (gameConfig.fundedValuationStage >= 1): units sold this
   * turn at each sector's fixed base mix price, anchor. The share price growth
   * premium reads its trend. Absent when the stage is off.
   */
  realOutputAnchor?: number;
  creditComposite: number;
  creditRating: string;
  /** Diagnostic margin data for debugging cost/revenue spikes */
  marginDiagnostic?: {
    effectiveMargin: number;
    commodityInputMod: number;
    commoditySurplusMod: number;
    exportPremiumMod: number;
    macroMod: number;
    stateMetricsMod: number;
    legacyStateMetricsMod?: number;
    growthCostRatio: number;
    sectorCount: number;
  };
}

/** Constituent-corp dividend owed to an index fund (cap-table `fundId`), in ₳. */
export interface FundDividendAccrual {
  fundId: ObjectId;
  corporationId: ObjectId;
  shares: number;
  amountAnchor: number;
}

/**
 * Sector bulk update emitted by the sector loop — always a single updateOne
 * with a `$set`, keyed by sector _id. Narrower than AnyBulkWriteOperation so
 * consumers (and tests) can read `op.updateOne` without union narrowing.
 */
export interface SectorUpdateOp {
  updateOne: {
    filter: {
      _id: ObjectId;
      /** Compare the turn snapshot before changing the operating share. */
      activeCapacityPercent?: number | { $exists: false };
    };
    /**
     * C4: not just `$set`. The turn's build-queue write is a `$pull` of the
     * orders that landed plus an `$inc` of the CIP they held, so that an order
     * a CEO places DURING the sector-compute phase survives the end-of-turn
     * bulkWrite instead of being erased by a whole-array `$set` from a stale
     * snapshot. The flip-turn growth credit is a `$push` in its own op.
     */
    update: {
      $set?: Record<string, unknown>;
      $pull?: Record<string, unknown>;
      $inc?: Record<string, number>;
      $push?: Record<string, unknown>;
    };
    /** Positional filters, used by the shortage build speed-up. */
    arrayFilters?: Record<string, unknown>[];
  };
}

/** Everything the sector-processing loop produces for downstream phases. */
export interface SectorCalculationsResult {
  /** The per-sector environment this turn ran with (read by the producer-market shadow). */
  sectorTurnEnv: import("./sectorTurnTypes").SectorTurnEnv;
  sectorOps: SectorUpdateOp[];
  corpOps: AnyBulkWriteOperation<Corporation>[];
  /** Live-balance guarded product-development cash debits, applied after all other corp cash ops. */
  manufacturingDevelopmentCashOps: AnyBulkWriteOperation<Corporation>[];
  corpSnapshots: CorpSnapshot[];
  ceoSalaryPayments: Map<string, Map<CurrencyCode, number>>;
  dividendPayments: Map<string, Map<CurrencyCode, number>>;
  /** Long-term direct personal dividends, in the same credited currency as dividendPayments. */
  capitalDividendPayments: Map<string, Map<CurrencyCode, number>>;
  /** Dividend amounts already taxed at source under the pass-through reform. */
  passThroughTaxedDividendPayments: Map<string, Map<CurrencyCode, number>>;
  /** Corp-held dividends (anchor) already taxed at source; excluded from the received-dividend tax. */
  corpDividendTaxedAtSourceAnchorByCorpId: Map<string, number>;
  /** Weighted taxable inclusion (anchor) for corp-to-corp dividends under tiered DRD rules. */
  corpDividendTaxableInclusionAnchorByCorpId?: Map<string, number>;
  /** Dividends owed to corporate shareholders, amounts in ₳ (internal) — convert to treasury currency when applying. */
  corpDividendPaymentsAnchorByCorpId: Map<string, number>;
  /** Same dividends split by the PAYING corp's currency (recipientId → payerCcy → ₳), for cross-currency FX spread. */
  corpDividendPaymentsAnchorByCorpCurrency: Map<string, Map<CurrencyCode, number>>;
  /** FX spreads skimmed from foreign operating income, denominated in the source currency, to route to the CB system. */
  sectorFxSpreadFees: Array<{ fromCurrency: CurrencyCode; toCurrency: CurrencyCode; fee: number }>;
  /** Dividends owed to index-fund holders (fundId on cap table), in ₳. */
  fundDividendAccruals: FundDividendAccrual[];
  /** Dividends on shares held in public float, paid to the equity pool in issuer-local currency. */
  equityPoolDividendAccruals: Array<{
    corporationId: ObjectId;
    currency: CurrencyCode;
    amountLocal: number;
  }>;
  /** Annualized operating income per country, split by corp-vs-sector country match. */
  domesticIncomeByCountry: Map<string, number>;
  foreignIncomeByCountry: Map<string, number>;
  /** Annualized operating income per operating state, split by corp-vs-sector country match. */
  domesticIncomeByOperatingState: Map<string, number>;
  foreignIncomeByOperatingState: Map<string, number>;
  /** O1c: paid growth cost (₳, per turn) summed per operating state. */
  growthInvestmentByOperatingState: Map<string, number>;
  /** Monopoly charge taken and paid to rivals this turn, by the country of the site. */
  monopolyChargeByCountry: import("@/lib/corporations/rules/monopolyChargeReceipts").MonopolyChargeTotals;
  totalRevenueGenerated: number;
  totalIncomeGenerated: number;
  sectorsProcessed: number;
  /**
   * Realized profit margin (net income before dividends ÷ revenue) per corp this
   * turn. Drives how fast a player CEO trains Business Acumen — better-run corps
   * teach more. Absent corps default to 0 (neutral) at the call site.
   */
  profitMarginByCorpId: Map<string, number>;
  /**
   * v2: per-state labour wage index (worker-weighted wage multiplier; 1.0 =
   * baseline). Persisted to macroMetrics.economic.labourWageIndex and read by the
   * macro coupling (migration pull) Empty when
   * the labour system is off.
   */
  labourWageIndexByState: Map<string, number>;
  /**
   * v2-3b: per-state automation index (worker-weighted laborCostMultiplier;
   * 1.0 = no automation tech, down to 1 − TECH_LABOR_REDUCTION_CAP at full
   * automation). Deliberately SEPARATE from labourWageIndexByState —
   * automation is excluded from the wage index by design (it cuts headcount,
   * not pay; see the comment at its accumulation site). Persisted to
   * macroMetrics.economic.automationIndex and read by the jobs-channel macro
   * coupling (unemployment) Empty when the
   * labour system is off.
   */
  automationIndexByState: Map<string, number>;
  /**
   * Phase 1 labour market telemetry: per-state sum of every sector's
   * revenue-implied headcount, i.e. how many jobs the corporate sector WANTS in
   * that state this turn. Compared against `macroMetrics.economic.laborForce` to
   * produce a tightness reading. Unlike the two indices above this is populated
   * regardless of whether the labour system is on, because desired headcount is
   * a property of the sector rather than of the wage system. The next turn uses
   * tightness for staffing, participation, and migration.
   */
  labourDemandByState: Map<string, number>;
  /** Desired-worker-weighted wage bid used to divide a scarce labour pool. */
  labourDemandWageIndexByState: Map<string, number>;
  /** 2027 world only: per-state workers automation methods no longer employ. */
  automationDisplacedByState?: Map<string, number>;
  /**
   * v3 Phase 6: strike trigger/resolution events emitted this turn, for
   * `index.ts` (which owns `db`) to translate into sentiment pulses. Empty
   * when the labour system is off or no sector crossed a strike-state
   * transition this turn.
   */
  strikeEvents: Array<{
    sectorId: string;
    sectorType: string;
    countryId: string;
    event:
      | "started"
      | "resolved_concession"
      | "resolved_waitout"
      | "resolved_banned"
      | "resolved_agreement";
  }>;
  /**
   * Extraction sectors that newly crossed into capacity-bound state this turn
   * (utilization dropped below CAPACITY_BINDING_THRESHOLD after being above it),
   * for index.ts (which owns db + corp ownership) to turn into player
   * notifications. Same "collect during the pure loop, consume after" pattern
   * as strikeEvents.
   */
  capacityBindingEvents: Array<{
    sectorId: string;
    corporationId: string;
    stateId: string;
    bindingResource: ExtractableResource;
    utilization: number;
  }>;
  /**
   * Marketing cash the sector pass settled per buying corp, per-turn anchor
   * basis: the capped, funded share of the delivered advertising book.
   * Read-only input to the advertising agreement attribution; no cash moves.
   */
  settledMarketingSpendAnchorByBuyerId: Map<string, number>;
  /**
   * Clearing value of actually delivered advertising per selling corp,
   * per-turn anchor basis. Read-only input to the attribution; no cash moves.
   */
  advertisingDeliveredAnchorBySellerId: Map<string, number>;
  /** Single-turn per-country real universal corporate tax receipts and covered bases (anchor units). */
  universalTaxByCountry?: import("./universalTaxTurn").UniversalTaxAccumulatorByCountry;
}
