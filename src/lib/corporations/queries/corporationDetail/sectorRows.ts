import { freeOwnSupply } from "@/lib/corporations/rules/freeOwnSupply";
import { writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { recordedSectorTax } from "@/lib/corporations/rules/sectorTaxes";
import { settlesThroughSecuredSale } from "@/lib/corporations/sectorSalePurchaseQuote";
import { storeGoodsResoldDaily } from "@/lib/stores/rules/storeRevenueDisplay";
import { loadOwnTruckTeuByState } from "@/lib/corporations/ownTruckHaul";
import { ownSiteDeliveries } from "@/lib/corporations/ownSiteDeliveries";
import type { CountryOperatingTotals } from "./countryStatements";
import {
  freeTransitionConversion,
  transitionReliefEligible,
  inTransitionWindow,
  TRANSITION_WINDOW_TURNS,
} from "@/lib/market/producerMarket/transitionRules";
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { TurnReferenceData } from "@/lib/corporations/turnReferenceData";
import type { FtaCoverage } from "@/lib/tariffs/ftaOverrides";
import type { StateViewContext } from "./stateViewContext";
import type { MarketViewContext } from "./marketViewContext";
import type { SectorCurrencyRestatement } from "./currencyRestatement";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  TURNS_PER_DAY,
  TYPE_SWITCH_PENALTY_TURNS,
  computeAllMarginModifiers,
  getHomeLocationMarginBonus,
  getStateSectorSpecializationMarginBonus,
  calculateWorkers,
  getDominanceRegulatoryBurden,
  softCapEffectiveMargin,
} from "@/lib/constants/corporations";
import type { StateMetricValues } from "@/lib/constants/corporations";
import { computeBlendedMarginModifiers } from "@/lib/constants/commodities";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  computeOwnershipMarginTerms,
  roundOwnershipTerms,
} from "@/lib/nationalization/ownershipMarginTerms";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { getInputMultiplier } from "@/lib/utils/productionPolicy";
import { priceRealizationFactor } from "@/lib/market/priceRealization";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import {
  CORP_GROWTH_TARGET_SPAN_TURNS,
  computeCorpRealizedGrowthRate,
} from "@/lib/corporations/realizedGrowth";
import { computeFillRate, fillRateBand } from "@/lib/corporations/financialFogOfWar";
import { settledOfferedUnits, soldShareForList } from "@/lib/corporations/fundedClearingReading";
import { summarizeBuildQueue } from "@/lib/corporations/sectorBuildQueue";
import {
  orderedOnTurnCost,
  queueUndeliveredCost,
  resolveBuildSettledTurn,
} from "@/lib/corporations/buildDelivery";
import { readPlantsPnl } from "@/lib/corporations/plantsPnlBasis";
import { sectorDailyRevenueBasis } from "@/lib/corporations/dailyRevenueBasis";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import {
  getForeignTariffMarginModifier,
  getDomesticTariffMalus,
  getTariffBlendWeights,
} from "@/lib/tariffs/tariffEffects";
import { getSubsidyMarginModifier } from "@/lib/subsidies/subsidyEffects";
import {
  marginEffectForModifier,
  computeRegionalConditionMargin,
} from "@/lib/states/conditions/marginEffects";
import { computeStateMetricMarginModifier } from "@/lib/corporations/sectorMetricMarginProfiles";
import { evaluateModifiers } from "@/lib/utils/approvalModifiers";
import { resolveGameYear } from "@/lib/era/era";
import { buildFlatMetrics } from "@/lib/utils/governmentApproval";
import {
  getEffectiveStrategyRates,
  STRATEGY_TRANSITION_MARGIN_PENALTY,
  STRATEGY_TRANSITION_TURNS,
} from "@/lib/constants/sectorStrategies";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import { sectorSiteStatement, scaleSiteStatement } from "@/lib/corporations/rules/siteStatement";
import {
  fundedSectorTotalCost,
  plantlessSectorView,
} from "@/lib/corporations/rules/plantlessSector";
import {
  computeSectorCommodityUnits,
  type CorpCommodityFlowContext,
  type FlowSector,
} from "@/lib/corporations/corpCommodityFlows";
import { plannedEconomyMediaSupplyFactor } from "@/lib/constants/sectorStrategies";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { fundedSaleRecord } from "@/lib/corporations/rules/fundedSaleRecord";

/**
 * Advertising counted from one news-media sector's exact commodity ledger
 * calculation, including the same economy, embargo, and diversion factors.
 */
export function mediaAdvertisingOutputForSector(
  sector: FlowSector,
  currentTurn: number,
  context: CorpCommodityFlowContext
): { units: number; factor: number } | null {
  if (sector.sectorType !== "media") return null;
  const planned = isPlannedEconomy(
    sector.countryId,
    context.currentYear,
    context.commandEconomyEnabled
  );
  return {
    units: computeSectorCommodityUnits(sector, currentTurn, context).supply.get("advertising") ?? 0,
    factor: plannedEconomyMediaSupplyFactor(sector.sectorType, planned),
  };
}

export function getEmptyStateMetricValues(): StateMetricValues {
  return {
    fullMetrics: null,
    unemploymentRate: null,
    gridReliability: null,
    corruptionIndex: null,
    workforceSkill: null,
    crimeRate: null,
    broadbandAccess: null,
    roadCondition: null,
    carbonEmissions: null,
    costOfLiving: null,
  };
}

export interface SectorModeFlags {
  plantsMode: boolean;
  commandEconomyEnabled: boolean;
  realizedGrowthRate: number | null;
  /** TEU this company's own trucks hauled last turn, per origin state. Empty below plants. */
  ownTruckTeuByState: Record<string, number>;
}

/**
 * Labour/plants mode flags plus the trailing-window realized growth rate.
 *
 * Plants tier: sectors are PLANTS, so the row's headline numbers become
 * physical (capacity, output, sales) rather than a growth rate. Below plants
 * every physical field is null and the legacy sector-average growth applies.
 */
export async function loadSectorModeFlags(
  db: Db,
  corporation: Corporation
): Promise<SectorModeFlags> {
  // Plants tier: sectors are PLANTS, so the row's headline numbers become
  // physical (capacity, output, sales) rather than a growth rate. Resolved
  // once here and published on the returned corporation so every client
  // surface reads one flag instead of each guessing from the presence of a
  // field. Below plants this is false and every field added below is null, so
  // a capital-tier world's payload is unchanged apart from the null keys.
  const plantsMode = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  const gameConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { commandEconomyEnabled: 1 } }
  );
  const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;

  // Under plants, `currentGrowthRate` is vestigial (always 0) since revenue
  // comes from produced units against plant capacity. Measure the corp's
  // realized revenue over a trailing window instead, wide enough that
  // annualizing does not amplify churn.
  const realizedGrowthRate = plantsMode
    ? computeCorpRealizedGrowthRate(
        (
          await corporationHistoryCollection<{ turn?: number; revenue?: number }>(db)
            .find(
              { corporationId: corporation._id },
              {
                sort: { turn: -1 },
                limit: CORP_GROWTH_TARGET_SPAN_TURNS + 1,
                projection: { turn: 1, revenue: 1 },
              }
            )
            .toArray()
        ).flatMap((row) =>
          typeof row.turn === "number" && typeof row.revenue === "number"
            ? [{ turn: row.turn, revenue: row.revenue }]
            : []
        )
      )
    : null;

  const ownTruckTeuByState = plantsMode ? await loadOwnTruckTeuByState(db, corporation) : {};

  return {
    plantsMode,
    commandEconomyEnabled,
    realizedGrowthRate,
    ownTruckTeuByState,
  };
}

export interface SectorRowContext {
  corporation: Corporation;
  sectors: CorporateSector[];
  currentTurn: number;
  /** `gameState.buildDeliverySettledTurn`: fallback for a sector with no delivery stamp. */
  worldBuildSettledTurn?: number | null;
  /** First funded turn of the market transition; absent before the funded market. */
  transitionFirstFundedTurn?: number;
  plantsMode: boolean;
  commandEconomyEnabled?: boolean;
  /** From loadSectorModeFlags; absent means no own-truck figure. */
  ownTruckTeuByState?: Record<string, number>;
  revenueRealizationRatio: number;
  restatement: SectorCurrencyRestatement;
  tariffs: Pick<TurnReferenceData, "allTariffs" | "activeFtaPairs" | "activeSubsidies">;
  tariffLookups: { blendPresenceKeys: Set<string>; ftaCoverage: FtaCoverage };
  stateCtx: StateViewContext;
  marketCtx: MarketViewContext;
  /**
   * The viewer is this corporation's CEO. Gates the sector levers only the
   * CEO can set (product quote policy, wage level): a rival reading them off
   * the payload would see a competitor's pricing and pay stance for free.
   */
  viewerIsCeo?: boolean;
}

/**
 * The sector levers only the CEO can set, for the CEO Office operations table.
 * Empty for every other viewer: a rival reading them off the payload would see
 * a competitor's product quote policy and pay stance for free.
 */
export function ceoSectorLevers(
  sector: Pick<CorporateSector, "pricingPosture" | "wageLevel" | "sellToRetailPool">,
  viewerIsCeo: boolean
): {
  pricingPosture?: number;
  wageLevel?: number;
  sellToRetailPool?: boolean;
} {
  if (!viewerIsCeo) return {};
  return {
    pricingPosture: sector.pricingPosture ?? 0,
    wageLevel: sector.wageLevel ?? 1,
    ...(typeof sector.sellToRetailPool === "boolean"
      ? { sellToRetailPool: sector.sellToRetailPool }
      : {}),
  };
}

export interface SectorFinancialTotals {
  /** The same sector lines, summed per country (the sector's host country). */
  byCountry: Record<string, CountryOperatingTotals>;
  totalRevenue: number;
  totalMaintenanceCosts: number;
  totalGrowthCosts: number;
  totalSubsidyBenefit: number;
  /** Government subsidy credited to the company on funded sectors, its own money line. */
  totalSubsidyReceived: number;
  /** Share of the monopoly charge paid to the company as a smaller rival, its own money line. */
  totalRivalPayout?: number;
  /** Named revenue effects summed over funded sectors, already inside revenue. */
  revenueEffects: { key: string; label: string; amount: number }[];
  /** State dominance cost summed over funded sectors, already inside maintenance. */
  totalDominanceCost: number;
  /** Intra-group supply rebates returned by seller sectors, already netted from totalRevenue. */
  totalGroupSupplyRebatePaid?: number;
  /** Intra-group supply rebates received by buyer sectors, already netted from totalMaintenanceCosts. */
  totalGroupSupplyRebateReceived?: number;
  totalRegulatoryBurden: number;
  totalLaborCosts: number;
  totalFreightCosts?: number;
  totalFreightIncome?: number;
  /** Stores: wholesale value of goods resold, inside totalRevenue and charged as its own cost. */
  totalStoreGoodsCost?: number;
}

export interface PhysicalRollups {
  totalCapacityUnits: number;
  totalProducedUnits: number;
  totalSoldUnits: number;
  /** Sum of each sector's shown sold share times its offered units, and those units. */
  soldShareWeighted?: number;
  soldShareWeight?: number;
  settledSold?: number;
  settledOffered?: number;
  missingSettledSales?: boolean;
  /** Units handed to the company's own sites, summed over sectors. */
  totalOwnSiteUnits: number;
  totalConstructionInProgressAnchor: number;
  mothballedSectorCount: number;
  buildingSectorCount: number;
  totalUnitsOnOrder: number;
}

/**
 * Per-sector detail rows plus corp-level financial totals.
 *
 * The row's headline numbers are single-currency: every stored host-currency
 * sector field is restated into the corp's home currency before any math.
 * Totals and the wage-bill/pension map accumulate as a side effect of the
 * row build, exactly as the inline loop always did.
 */
export function buildSectorDetails(ctx: SectorRowContext) {
  const {
    corporation,
    sectors,
    currentTurn,
    plantsMode,
    commandEconomyEnabled = false,
    revenueRealizationRatio,
    restatement,
    tariffs,
    tariffLookups,
    stateCtx,
    marketCtx,
    viewerIsCeo = false,
  } = ctx;
  const { allTariffs, activeFtaPairs, activeSubsidies } = tariffs;
  const { blendPresenceKeys, ftaCoverage } = tariffLookups;
  const {
    states,
    stateMetricsMap,
    stateCountryMap,
    stateNameMap,
    stateResourceCapacityByState,
    politicalBaseModifiersByState,
    macroByCountry,
    sociByCountry,
    investorConfidenceByCountry,
    economicModelByCountry,
    gameState,
  } = stateCtx;
  const {
    marketShareBySectorId,
    globalBalances,
    nationalBalancesByCountry,
    rawStateBalances,
    globalPriceRatioByCommodity,
  } = marketCtx;
  const sectorFieldToCorpCcy = restatement.toCorpCurrency;
  const sectorFieldToAnchor = restatement.toAnchor;

  let totalRevenue = 0;
  let totalMaintenanceCosts = 0;
  const byCountry: Record<string, CountryOperatingTotals> = {};
  let totalGrowthCosts = 0;
  let totalSubsidyBenefit = 0;
  let totalSubsidyReceived = 0;
  let totalRivalPayout = 0;
  let totalDominanceCost = 0;
  let totalGroupSupplyRebatePaid = 0;
  let totalGroupSupplyRebateReceived = 0;
  const revenueEffectsByKey = new Map<string, { key: string; label: string; amount: number }>();
  let totalRegulatoryBurden = 0;
  let totalLaborCosts = 0;
  let totalFreightCosts = 0;
  let totalStoreGoodsCost = 0;
  let totalFreightIncome = 0;
  const wageBillAnchorPerTurnBySectorId = new Map<string, number>();

  // Corp-level physical rollups (plants only). These are the physical P&L's
  // top line: what the corporation can make, what it did make, what it sold,
  // and what it has paid for but cannot use yet.
  let totalCapacityUnits = 0;
  let totalProducedUnits = 0;
  let totalSoldUnits = 0;
  let soldShareWeighted = 0;
  let soldShareWeight = 0;
  let settledSold = 0;
  let settledOffered = 0;
  let missingSettledSales = false;
  let totalOwnSiteUnits = 0;
  let totalConstructionInProgressAnchor = 0;
  let mothballedSectorCount = 0;
  let buildingSectorCount = 0;
  let totalUnitsOnOrder = 0;

  const sectorDetails = sectors.map((storedSector) => {
    // A plants sector with no plants yet carries its opening stamps (a
    // nameplate revenue and a starting crew) until its first turn zeroes them.
    const sector = plantsMode ? plantlessSectorView(storedSector) : storedSector;
    const st = sector.sectorType;
    const metrics = stateMetricsMap.get(sector.stateId) ?? getEmptyStateMetricValues();

    const stateBalances = rawStateBalances.get(sector.stateId) ?? new Map();
    const sectorCountryId =
      sector.countryId ?? stateCountryMap.get(sector.stateId) ?? corporation.countryId;
    const nationalBalances = nationalBalancesByCountry.get(sectorCountryId) ?? new Map();
    const { globalWeight, nationalWeight, localWeight } = getTariffBlendWeights(
      allTariffs,
      sectorCountryId,
      st,
      blendPresenceKeys,
      ftaCoverage
    );
    const commoditySupplyDemandBlendPct = {
      global: Math.round(globalWeight * 10000) / 100,
      national: Math.round(nationalWeight * 10000) / 100,
      local: Math.round(localWeight * 10000) / 100,
    };
    const sectorEffectiveRates = getEffectiveStrategyRates(
      st,
      sector.strategyId ?? "standard",
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      currentTurn,
      gameState?.preset,
      gameState?.hardwareInputReliefStartTurn
    );
    const effectiveSupply = applyExtractionResourceCapacityToSupply(
      st,
      sectorEffectiveRates.supply,
      stateResourceCapacityByState.get(sector.stateId)
    );
    const { inputMod, surplusMod } = computeBlendedMarginModifiers(
      st,
      globalBalances,
      nationalBalances,
      stateBalances,
      globalWeight,
      nationalWeight,
      localWeight,
      effectiveSupply,
      sectorEffectiveRates.demand
    );
    const commodityMod = inputMod + surplusMod;

    const corpCountryId = corporation.countryId;
    const homeLocationBonus = getHomeLocationMarginBonus(
      sector.stateId,
      corporation.headquartersState,
      sectorCountryId,
      corpCountryId
    );
    const stateSectorSpecializationMod = getStateSectorSpecializationMarginBonus(
      states.find((s) => s._id === sector.stateId)?.sectorSpecializations,
      st
    );
    const macroEcon = macroByCountry.get(sectorCountryId);
    const typeSwitchPenaltyActive =
      corporation.typeSwitchTurn != null &&
      currentTurn - corporation.typeSwitchTurn < TYPE_SWITCH_PENALTY_TURNS;
    const foreignTariffMod = getForeignTariffMarginModifier(
      allTariffs,
      sectorCountryId,
      st,
      corpCountryId,
      corporation._id,
      activeFtaPairs
    );
    const domesticTariffMod = getDomesticTariffMalus(
      allTariffs,
      sectorCountryId,
      st,
      corpCountryId,
      ftaCoverage
    );
    const subsidyMod = getSubsidyMarginModifier(
      activeSubsidies,
      corporation.headquartersState,
      st,
      sector.stateId,
      sector.strategyId,
      sectorCountryId,
      corpCountryId
    );
    const transitionProgress =
      sectorEffectiveRates.isTransitioning && sector.transitionStartTurn != null
        ? Math.min(
            1,
            Math.max(0, (currentTurn - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
          )
        : 0;
    const strategyTransitionMod = sectorEffectiveRates.isTransitioning
      ? sector.transitionStartTurn != null
        ? transitionProgress * STRATEGY_TRANSITION_MARGIN_PENALTY
        : STRATEGY_TRANSITION_MARGIN_PENALTY
      : 0;
    const sectorMarketSharePct = marketShareBySectorId.get(sector._id.toString()) ?? 0;
    const stateMetricMargin = computeStateMetricMarginModifier({
      sectorType: st,
      strategyId: sector.strategyId ?? "standard",
      transitionFromStrategyId: sector.transitionFromStrategyId,
      transitionProgress,
      stateMetrics: metrics.fullMetrics ?? null,
      // SP4 §4a: political margin overlay for playable regions.
      politicalBaseModifiers: politicalBaseModifiersByState.get(sector.stateId) ?? null,
      countryId: sectorCountryId,
      // Live year for the era existence gate; null while the flag is off.
      year: gameState ? resolveGameYear(gameState) : null,
    });
    const regionalConditionsModifiers = metrics.fullMetrics
      ? evaluateModifiers(buildFlatMetrics(metrics.fullMetrics), {
          preset: gameState?.preset,
          countryId: metrics.fullMetrics?.countryId ?? sectorCountryId,
          // Live year for era-aware margins; null while the flag is off.
          year: gameState ? resolveGameYear(gameState) : null,
        }).map((m) => ({
          id: m.id,
          label: m.label,
          effect: m.effect,
          marginEffect:
            m.marginEffect ??
            (m.source === "address" ? 0 : marginEffectForModifier(m.effect, m.id)),
          source: m.source,
        }))
      : [];
    const regionalConditionsModifier = computeRegionalConditionMargin(regionalConditionsModifiers);
    const mods = computeAllMarginModifiers(
      st,
      sector.profitMargin,
      metrics,
      commodityMod,
      homeLocationBonus,
      corporation.type,
      sectors.length,
      macroEcon,
      corporation.logisticsStrength ?? 0,
      corporation.secondaryType,
      typeSwitchPenaltyActive,
      foreignTariffMod,
      domesticTariffMod,
      subsidyMod,
      strategyTransitionMod,
      stateSectorSpecializationMod,
      sectorMarketSharePct,
      sector.negativeProductionSustainedTurns ?? 0,
      sector.productionPolicyLevel ?? 0,
      {
        total: stateMetricMargin.cappedTotal,
        legacyTotal: stateMetricMargin.legacyTotal,
        contributions: stateMetricMargin.contributions,
        headlineModifiers: stateMetricMargin.headlineModifiers,
      },
      isStateOwned(corporation),
      regionalConditionsModifier,
      regionalConditionsModifiers.map((m) => ({
        label: m.label,
        marginEffect: m.marginEffect ?? 0,
      })),
      sector.sprawlMarginPp ?? null,
      sector.dominanceMarginPenaltyPp ?? null
    );

    // See the spread site below: the corporation-detail payload deliberately
    // omits the per-metric rationale list, which only the sector sub-page uses.
    const { stateMetricContributions: _stateMetricContributions, ...modsForApi } = mods;

    // Keep CEO statement and settings cap on one basis: exact per-sector
    // realization when present, else the history-derived corp ratio, plus
    // freight credits. Stored amounts are restated from host to corp currency.
    const revenueBasis = sectorDailyRevenueBasis(
      sector,
      revenueRealizationRatio,
      sectorFieldToCorpCcy
    );
    const sectorRevenueLocal = revenueBasis.nameplateRevenueLocal;
    const sectorGrowthCostLocal = sectorFieldToCorpCcy(sector.currentGrowthCost, sector);
    const sectorRealizedRevenueLocal = revenueBasis.realizedRevenueLocal;
    const sectorLaborCostLocal =
      typeof sector.laborCost === "number" ? sectorFieldToCorpCcy(sector.laborCost, sector) : null;
    const freightCost = sectorFieldToCorpCcy(sector.freightBillingCharge ?? 0, sector);
    const freightIncome = revenueBasis.freightIncomeLocal;
    const financialRevenue = revenueBasis.financialRevenueLocal;
    // A store's revenue is shown at the full value of the goods it sold to
    // households, with what it paid producers as
    // its own cost line, so profit is still the markup less running costs.
    // The engine's economic revenue stays the markup: compliance, overhead and
    // revenue effects are charged on it, and nothing here changes them.
    const storeGoodsCost = sectorFieldToCorpCcy(
      storeGoodsResoldDaily(sector, TURNS_PER_DAY, sectorFieldToAnchor(1, sector)),
      sector
    );
    const shownRevenue = financialRevenue + storeGoodsCost;
    // Ownership terms the turn applies inside the margin stack: SOE efficiency
    // (spec §11.3), expropriation risk (spec §12.4 feed 1), economic-model
    // alignment (§6.2). Same shared functions and inputs as the turn.
    const ownershipTerms = computeOwnershipMarginTerms({
      corporation,
      sector,
      sectorType: st,
      corruptionIndex: metrics.fullMetrics?.governance?.corruptionIndex?.value ?? null,
      governmentTransparency:
        metrics.fullMetrics?.governance?.governmentTransparency?.value ?? null,
      ownerSoci: sociByCountry.get(corporation.countryOwnerId ?? "") ?? 0,
      investorConfidence: investorConfidenceByCountry.get(sectorCountryId),
      economicModel: economicModelByCountry.get(sectorCountryId),
    });
    const soeEfficiency = ownershipTerms.soeEfficiencyModifier;
    const expropriationRisk = ownershipTerms.expropriationRiskModifier;
    const stackMargin = softCapEffectiveMargin(
      mods.effective +
        soeEfficiency +
        expropriationRisk +
        ownershipTerms.economicModelAlignmentModifier
    );
    // The margin the engine ACTUALLY applied last turn. Under plants the stored
    // field is an OUTPUT of the physical P&L (sectorTurn.ts P3.5:
    // derivedMarginPct = 100 × (1 − operatingCost/revenue), with labor, upkeep
    // and inputs all inside operatingCost), and this query is its documented
    // reader. The stack recomputed above knows nothing about physical costs —
    // on prod it overstated every corp-484 sector by 20-55pts, inflating the
    // projected income ~2.6x over realized and the balance-sheet sector NPV
    // 2.2x over the capital book the share price uses (ops-knowledge:
    // ahd-corp-sector-npv-divergence). Money uses the engine figure; the stack
    // survives only as the advisory modifier breakdown and as the fallback for
    // legacy sectors that predate the stored field. Below plants the stored
    // value IS last turn's stack, so this is a no-op there.
    const engineMargin =
      typeof sector.effectiveProfitMargin === "number" ? sector.effectiveProfitMargin : null;
    const effectiveProfitMargin = engineMargin ?? stackMargin;
    // The turn's own lines when the sector has them, restated into
    // the corp's currency. Inverting `effectiveProfitMargin` cannot be right:
    // it is this P&L's capped OUTPUT, so at the cap it recovers a zero
    // operating cost from a negative one (profit == revenue), and in every case
    // it drops upkeep and compliance, which the margin's scope excludes and the
    // profit includes. The inversion stays as the fallback for rows that
    // predate the field. See `plantsPnlBasis.ts`.
    const enginePnl = readPlantsPnl(sector);
    // A funded row books compliance beside its total cost but carries no full
    // engine P&L; its own line keeps it out of maintenance.
    const fundedCompliance =
      !enginePnl &&
      sector.plantsPnl?.source === "funded" &&
      typeof sector.plantsPnl.compliance === "number" &&
      Number.isFinite(sector.plantsPnl.compliance)
        ? sectorFieldToCorpCcy(sector.plantsPnl.compliance, sector)
        : null;
    // The corporation pays the full physical bill, not only the operating-margin
    // subset. Compliance and stored growth have their own statement lines.
    // A funded row's own bill when it has one: rebuilding it from the margin
    // gives zero for a sector that sold nothing, and its stock then read as profit.
    const fundedTotalCost = enginePnl ? null : fundedSectorTotalCost(sector.plantsPnl);
    const maintenance = enginePnl
      ? sectorFieldToCorpCcy(enginePnl.totalCost - enginePnl.compliance, sector) -
        sectorGrowthCostLocal
      : fundedTotalCost != null
        ? sectorFieldToCorpCcy(fundedTotalCost, sector) - (fundedCompliance ?? 0)
        : (financialRevenue - freightIncome) * (1 - effectiveProfitMargin / 100) -
          (fundedCompliance ?? 0);
    // Funded market: the owner's result counts transition support received and
    // output sent to stock at cost, both written beside the booked profit.
    const fundedResultAdjust = sectorFieldToCorpCcy(
      (sector.plantsPnl?.transitionSupport ?? 0) + (sector.plantsPnl?.stockAddedAtCost ?? 0),
      sector
    );
    const profit =
      (enginePnl
        ? sectorFieldToCorpCcy(enginePnl.profit, sector)
        : financialRevenue -
          freightIncome -
          maintenance -
          sectorGrowthCostLocal -
          (fundedCompliance ?? 0)) +
      freightIncome -
      freightCost +
      fundedResultAdjust;
    // Physical cost decomposition for the margin drilldown. Percentage points
    // of REALIZED revenue, mirroring the engine's own cost legs:
    //  - inputs: recipe rates x realized unit prices (priceRealizationFactor,
    //    the same damped/clamped function computeInputsCost bills through),
    //    on the nameplate basis the recipe is expressed against.
    //  - wages: the persisted labor bill.
    //  - other: everything else the engine charged (upkeep, other opex,
    //    financial legs, calibration residual) = the exact remainder, so the
    //    three lines always reconcile to the engine margin.
    // null below plants or when the engine margin / realized revenue are
    // absent; the drilldown falls back to the additive view there.
    const physicalCosts = (() => {
      if (!plantsMode || engineMargin == null) return null;
      const realized = sectorRealizedRevenueLocal;
      if (realized == null || !(realized > 0)) return null;
      // Exact when the turn's lines are on the row: no re-derivation of the
      // input bill, policy stack gets its own line, and both surfaces agree
      // line for line.
      if (enginePnl && enginePnl.revenue > 0) {
        const pp = (v: number) => Math.round((v / enginePnl.revenue) * 1000) / 10;
        return {
          inputsPp: pp(enginePnl.inputs),
          laborPp: enginePnl.labour > 0 ? pp(enginePnl.labour) : null,
          // Everything else the margin's scope charges, policy credit excluded
          // so it can be named. Upkeep and compliance are deliberately absent:
          // they are outside the margin, and folding them in here would make
          // the lines stop summing to it.
          otherPp: pp(enginePnl.otherOpex + enginePnl.financialLegs),
          // Signed, positive = credit.
          policyPp: pp(enginePnl.policyCredit),
        };
      }
      const measuredCapacity = sector.operatingCapacityUnits ?? sector.capitalStock;
      const util =
        Number.isFinite(measuredCapacity) &&
        (measuredCapacity as number) > 0 &&
        Number.isFinite(sector.producedUnits)
          ? Math.max(
              0,
              Math.min(1, (sector.producedUnits as number) / (measuredCapacity as number))
            )
          : 1;
      const inputMult = getInputMultiplier(sector.productionPolicyLevel ?? 0);
      let inputsBill = 0;
      for (const [commodity, rate] of Object.entries(sectorEffectiveRates.demand) as [
        CommodityType,
        number,
      ][]) {
        if (!(rate > 0)) continue;
        inputsBill +=
          sectorRevenueLocal *
          rate *
          priceRealizationFactor(globalPriceRatioByCommodity.get(commodity)) *
          util *
          inputMult;
      }
      const inputsPp = Math.round((inputsBill / realized) * 1000) / 10;
      const laborPp =
        sectorLaborCostLocal != null && sectorLaborCostLocal > 0
          ? Math.round((sectorLaborCostLocal / realized) * 1000) / 10
          : null;
      const otherPp =
        Math.round((100 - effectiveProfitMargin - inputsPp - (laborPp ?? 0)) * 10) / 10;
      return { inputsPp, laborPp, otherPp, policyPp: 0 };
    })();
    // Local-cell share only: this query scopes to the corp's own buckets, so a
    // correct NATIONAL share (which the turn charges the burden on — see
    // buildNationalDominanceShareBySectorId) isn't available here without a
    // country-wide query. Displayed burden is a lower bound for a spread champion.
    const regulatoryBurdenRate = getDominanceRegulatoryBurden(sectorMarketSharePct);
    const sectorRegulatoryBurden = enginePnl
      ? sectorFieldToCorpCcy(enginePnl.compliance, sector)
      : (fundedCompliance ?? financialRevenue * regulatoryBurdenRate);
    // Freight settles alongside plantsPnl, so neither leg is in its totals.
    totalRevenue += shownRevenue;
    totalStoreGoodsCost += storeGoodsCost;
    totalFreightCosts += freightCost;
    totalFreightIncome += freightIncome;
    totalMaintenanceCosts += maintenance;
    if (sectorLaborCostLocal != null && sectorLaborCostLocal > 0) {
      totalLaborCosts += sectorLaborCostLocal;
      // Same wage bill in ₳ on the per-turn clock the pension pass charges on,
      // keyed by sector so a collective agreement can pick out just the sectors
      // it covers.
      wageBillAnchorPerTurnBySectorId.set(
        sector._id.toString(),
        sectorFieldToAnchor(sector.laborCost as number, sector) / TURNS_PER_DAY
      );
    }
    totalGrowthCosts += sectorGrowthCostLocal;
    totalRegulatoryBurden += sectorRegulatoryBurden;
    // Same lines, kept per country for the country view of the statement.
    const country = (byCountry[sectorCountryId] ??= {
      sectorCount: 0,
      revenue: 0,
      freightIncome: 0,
      maintenance: 0,
      labor: 0,
      freightCosts: 0,
      storeGoodsCost: 0,
      growthCosts: 0,
      regulatoryBurden: 0,
    });
    country.sectorCount += 1;
    country.revenue += shownRevenue;
    country.storeGoodsCost = (country.storeGoodsCost ?? 0) + storeGoodsCost;
    country.freightIncome += freightIncome;
    country.maintenance += maintenance;
    if (sectorLaborCostLocal != null && sectorLaborCostLocal > 0) {
      country.labor += sectorLaborCostLocal;
    }
    country.freightCosts += freightCost;
    country.growthCosts += sectorGrowthCostLocal;
    country.regulatoryBurden += sectorRegulatoryBurden;
    // A funded sector is paid its subsidy in money; the margin estimate only
    // describes sectors the legacy pass still runs.
    const subsidyPaid =
      sector.plantsPnl?.source === "funded" && typeof sector.plantsPnl.subsidyReceived === "number"
        ? sectorFieldToCorpCcy(sector.plantsPnl.subsidyReceived, sector)
        : null;
    if (subsidyPaid != null) totalSubsidyReceived += subsidyPaid;
    if (sector.plantsPnl?.source === "funded") {
      totalRivalPayout += sectorFieldToCorpCcy(sector.plantsPnl.rivalPayout ?? 0, sector);
      totalDominanceCost += sectorFieldToCorpCcy(sector.plantsPnl.dominanceCost ?? 0, sector);
      totalGroupSupplyRebatePaid += sectorFieldToCorpCcy(
        sector.plantsPnl.groupSupplyRebatePaid ?? 0,
        sector
      );
      totalGroupSupplyRebateReceived += sectorFieldToCorpCcy(
        sector.plantsPnl.groupSupplyRebateReceived ?? 0,
        sector
      );
      for (const effect of sector.plantsPnl.revenueEffects ?? []) {
        const line = revenueEffectsByKey.get(effect.key) ?? {
          key: effect.key,
          label: effect.label,
          amount: 0,
        };
        line.amount += sectorFieldToCorpCcy(effect.amount, sector);
        revenueEffectsByKey.set(effect.key, line);
      }
    } else totalSubsidyBenefit += financialRevenue * (subsidyMod / 100);

    // ── Plants-tier physicals ────────────────────────────────────────────
    // `capitalStock`, `producedUnits` and `soldUnits` share one basis: output
    // units on the same DAILY clock as `revenue` (under plants the stored
    // nameplate revenue IS `capitalStock × mixPrice`). So no rescaling here —
    // rescaling is exactly how the two clocks got mixed up before.
    const capacityUnits =
      plantsMode && Number.isFinite(sector.operatingCapacityUnits ?? sector.capitalStock)
        ? (sector.operatingCapacityUnits ?? sector.capitalStock ?? null)
        : null;
    const plantCount =
      plantsMode && Number.isInteger(sector.plantCount) && (sector.plantCount ?? 0) >= 0
        ? (sector.plantCount as number)
        : plantsMode
          ? seedPlantLedger(sector, sector.capitalStock).plantCount
          : null;
    const producedUnits =
      plantsMode && Number.isFinite(sector.producedUnits) ? (sector.producedUnits as number) : null;
    const commodityContext: CorpCommodityFlowContext = {
      plantsEnabled: plantsMode,
      isNatcorp: corporation.countryOwnerId != null,
      eraUnitScale: getEraUnitScale(resolvePresetIdFromGameState(stateCtx.gameState)),
      currentYear: stateCtx.gameState?.currentYear,
      commandEconomyEnabled,
      preset: resolvePresetIdFromGameState(stateCtx.gameState),
      hardwareInputReliefStartTurn: stateCtx.gameState?.hardwareInputReliefStartTurn,
    };
    const mediaAdvertisingOutput = mediaAdvertisingOutputForSector(
      {
        ...sector,
        countryId: sectorCountryId,
        revenueAnchor: restatement.toAnchor(sector.revenue ?? 0, sector),
      },
      currentTurn,
      commodityContext
    );
    const mediaAdvertisingCampaignUnits = mediaAdvertisingOutput?.units ?? null;
    const mediaAdvertisingCampaignFactor = mediaAdvertisingOutput?.factor ?? null;
    const soldUnits =
      plantsMode && Number.isFinite(sector.soldUnits) ? (sector.soldUnits as number) : null;
    const constructionInProgressAnchor = plantsMode
      ? Math.max(
          0,
          queueUndeliveredCost(
            Array.isArray(sector.buildQueue) ? sector.buildQueue : [],
            currentTurn
          )
        )
      : null;
    const constructionOrderedAnchor = plantsMode
      ? orderedOnTurnCost(Array.isArray(sector.buildQueue) ? sector.buildQueue : [], currentTurn)
      : null;
    const buildQueueSummary = plantsMode
      ? summarizeBuildQueue(
          sector.buildQueue,
          currentTurn,
          resolveBuildSettledTurn(
            currentTurn,
            sector.buildDeliverySettledTurn,
            ctx.worldBuildSettledTurn
          )
        )
      : null;
    // The settled receipt is the record of what buyers took of what was offered,
    // the same reading the sector page uses. Units sold from stock count on both
    // sides, so a plant selling its stock cannot read 100% here and less there.
    const legacyFillRate = computeFillRate(producedUnits, soldUnits);
    const sectorFillRate = plantsMode
      ? soldShareForList(
          fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn),
          currentTurn,
          legacyFillRate
        )
      : legacyFillRate;
    // Share of the fill shortfall that is a DELIVERY failure, not a demand
    // failure. The row shows one fill number and a player reads every point of
    // missing fill as "nobody wanted it", which is the opposite instruction
    // from what a freight-limited sector needs. Null outside plants and when
    // the freight pass has written nothing. The legacy pass measures it against
    // its own fill, so a plant with a funded sale record shows none.
    const legacyDelivery =
      plantsMode && !fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn);
    const deliveryLimitedFraction =
      legacyDelivery && Number.isFinite(sector.deliveryLimitedFraction)
        ? Math.max(0, Math.min(1, sector.deliveryLimitedFraction as number))
        : null;
    const deliveryLimitedFreightClass =
      legacyDelivery &&
      (sector.deliveryLimitedFreightClass === "bulk" ||
        sector.deliveryLimitedFreightClass === "special" ||
        sector.deliveryLimitedFreightClass === "grid")
        ? sector.deliveryLimitedFreightClass
        : null;
    const mothballed = plantsMode ? sector.mothballed === true : false;
    // One receipt-backed statement for every owner-facing monetary reading.
    // The existing economic fields below remain the company's external basis.
    const ownSite = plantsMode ? ownSiteDeliveries(sector.producerSettlement, currentTurn) : null;
    const supplyView = plantsMode
      ? scaleSiteStatement(
          sectorSiteStatement(sector, {
            revenue:
              revenueBasis.realizedRevenueLocal != null
                ? revenueBasis.realizedRevenueLocal / sectorFieldToCorpCcy(1, sector)
                : (financialRevenue - freightIncome) / sectorFieldToCorpCcy(1, sector),
            totalCost:
              (financialRevenue - profit + fundedResultAdjust - freightCost) /
              sectorFieldToCorpCcy(1, sector),
            freightIncome: sector.freightBillingCredit ?? 0,
            freightCost: sector.freightBillingCharge ?? 0,
            ownSiteValue: ownSite
              ? (ownSite.valueAnchor * TURNS_PER_DAY) / sectorFieldToAnchor(1, sector)
              : 0,
          }),
          sectorFieldToCorpCcy(1, sector)
        )
      : null;
    const ownSupply = plantsMode && viewerIsCeo ? freeOwnSupply(sector) : null;
    const sectorNetMargin = supplyView?.netMarginPct ?? null;
    const fillAdjustedMarginPct =
      sectorNetMargin == null ? null : Math.round(sectorNetMargin * 10) / 10;

    if (plantsMode) {
      const receipt = fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn);
      if (
        receipt &&
        receipt.turn === currentTurn &&
        typeof receipt.offeredUnits === "number" &&
        Number.isFinite(receipt.offeredUnits) &&
        receipt.offeredUnits >= 0 &&
        typeof receipt.soldUnits === "number" &&
        Number.isFinite(receipt.soldUnits) &&
        receipt.soldUnits >= 0
      ) {
        settledOffered += receipt.offeredUnits;
        settledSold += receipt.soldUnits;
      } else {
        missingSettledSales = true;
      }
      totalCapacityUnits += capacityUnits ?? 0;
      totalProducedUnits += producedUnits ?? 0;
      totalSoldUnits += soldUnits ?? 0;
      if (sectorFillRate != null) {
        const weight =
          settledOfferedUnits(
            fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn),
            currentTurn
          ) ?? producedUnits;
        if (weight != null && weight > 0) {
          soldShareWeighted += sectorFillRate * weight;
          soldShareWeight += weight;
        }
      }
      totalOwnSiteUnits += (producedUnits ?? 0) * (ownSite?.share ?? 0);
      totalConstructionInProgressAnchor += constructionInProgressAnchor ?? 0;
      if (mothballed) mothballedSectorCount += 1;
      if (buildQueueSummary) {
        buildingSectorCount += 1;
        totalUnitsOnOrder += buildQueueSummary.unitsOrdered;
      }
    }

    return {
      _id: sector._id,
      stateId: sector.stateId,
      countryId: sector.countryId,
      stateName: stateNameMap.get(sector.stateId) ?? sector.stateId,
      sectorType: sector.sectorType,
      sectorLabel: OPERATING_SECTOR_TYPE_LABELS[st],
      displayName: sector.displayName ?? null,
      targetGrowthRate:
        sector.targetGrowthRate ?? sector.currentGrowthRate ?? sector.growthRate ?? 0,
      currentGrowthRate: sector.currentGrowthRate ?? sector.growthRate ?? 0,
      currentGrowthCost: Math.round(sectorGrowthCostLocal),
      revenue: Math.round(sectorRevenueLocal),
      // Suspended by a total embargo the operating country has against this
      // corp's nation — surfaced so the $0 reads as a suspension, not a bug.
      embargoSuspended: sector.embargoSuspended ?? false,
      financialRevenue: Math.round(shownRevenue),
      /** Store only: wholesale value of the goods resold, inside `financialRevenue`. */
      storeGoodsCost: Math.round(storeGoodsCost),
      // Exact realized revenue when persisted (null on not-yet-reprocessed
      // sectors, where financialRevenue used the blended-ratio fallback).
      realizedRevenue:
        sectorRealizedRevenueLocal != null
          ? Math.round(sectorRealizedRevenueLocal + storeGoodsCost)
          : null,
      profitMargin: sector.profitMargin,
      effectiveProfitMargin:
        plantsMode &&
        shownRevenue > 0 &&
        ((profit > 0 && effectiveProfitMargin < 0) || (profit < 0 && effectiveProfitMargin > 0))
          ? Math.round((profit / shownRevenue) * 1000) / 10
          : effectiveProfitMargin,
      effectiveMarginModelled: sector.effectiveMarginModelled === true,
      // "physical": effectiveProfitMargin is the engine's derived margin and
      // `physicalCosts` explains it; "additive": legacy stack recompute.
      marginBasis: physicalCosts != null ? ("physical" as const) : ("additive" as const),
      physicalCosts,
      fillAdjustedMarginPct,
      marketSharePercent: sectorMarketSharePct,
      // The per-metric rationale list (`stateMetricContributions`) is computed
      // above for the sector sub-page's margins payload, but it is ~188 entries
      // and ~54 KB per sector on a live corporation — 94% of this response —
      // and nothing that consumes the corporation detail payload reads it.
      // MarginsPanel gets its own copy from GET /api/corporations/:id/sectors/:sectorId.
      ...modsForApi,
      ...roundOwnershipTerms(ownershipTerms),
      commoditySupplyDemandBlendPct,
      profit: Math.round(profit),
      siteStatement: supplyView,
      recordedTax: ctx.viewerIsCeo
        ? recordedSectorTax(
            sector.corporateTaxAssessment,
            TURNS_PER_DAY * (restatement.corpCurrency ? restatement.corpRate : 1)
          )
        : null,
      // Profit with internal supply income and charges counted, display only.
      // Null when there are no internal lines, so the row shows `profit`.
      managementProfit:
        supplyView && (supplyView.income > 0 || supplyView.charge > 0)
          ? Math.round(supplyView.profit)
          : null,
      // Free transfers: what this site sent to its own sites at its own asking
      // price, per day in the corp's currency. A memo, never booked.
      ownSiteMemoValue:
        supplyView && supplyView.ownSiteMemo > 0 ? Math.round(supplyView.ownSiteMemo) : null,
      // What the site is worth once goods it gave and took for free are counted.
      companyWorth: ownSupply
        ? Math.round(
            profit +
              writeCorpEconomicLocal(
                (ownSupply.given - ownSupply.taken) * TURNS_PER_DAY,
                restatement.corpCurrency,
                restatement.corpRate
              )
          )
        : null,
      workers:
        sector.workers ??
        calculateWorkers(sectorFieldToAnchor(sector.revenue, sector), metrics.workforceSkill),
      workersDesired:
        sector.workersDesired ??
        calculateWorkers(sectorFieldToAnchor(sector.revenue, sector), metrics.workforceSkill),
      labourStaffingFactor: sector.labourStaffingFactor ?? 1,
      strategyId: sector.strategyId ?? "standard",
      stateResources: stateResourceCapacityByState.has(sector.stateId)
        ? (stateResourceCapacityByState.get(sector.stateId) ?? null)
        : undefined,
      transitionFromStrategyId: sector.transitionFromStrategyId ?? null,
      transitionStartTurn: sector.transitionStartTurn ?? null,
      transitionCooldownUntilTurn: sector.transitionCooldownUntilTurn ?? null,
      cutoverTransition: transitionView(sector, ctx.currentTurn, ctx.transitionFirstFundedTurn),
      lastDecommission: sector.lastDecommission ?? null,
      isReversing: sector.isReversing ?? false,
      productionPolicy: sector.productionPolicy ?? 0,
      productionPolicyLevel: sector.productionPolicyLevel ?? 0,
      ...ceoSectorLevers(sector, viewerIsCeo),
      forSale: sector.forSale
        ? {
            listedAt: sector.forSale.listedAt,
            foreclosed: sector.forSale.foreclosed,
            pledged: settlesThroughSecuredSale(sector.constructionFinancing),
            priceAnchor: sector.forSale.priceAnchor,
            npvAnchor: sector.forSale.npvAnchor,
          }
        : null,
      // Plants-tier physicals. Null outside plants — never removed, so a
      // capital-tier client keeps reading exactly the fields it always did.
      capacityUnits,
      plantCount,
      producedUnits,
      mediaAdvertisingCampaignUnits,
      mediaAdvertisingCampaignFactor,
      soldUnits,
      // Exact ratio. The API layer replaces this with null (and keeps only the
      // band) for a viewer without insider access — see financialFogOfWar.
      fillRate: sectorFillRate,
      fillRateBand: fillRateBand(sectorFillRate),
      // Share of output handed to the company's own other sites (no sale, no
      // revenue). Null when none, or not last turn's receipt.
      ownSiteShare: ownSite?.share ?? null,
      // TEU the company's own trucks hauled out of this state last turn.
      // Logistics rows only; null when none.
      ownTruckHaulTeu:
        plantsMode && sector.sectorType === "logistics"
          ? (ctx.ownTruckTeuByState?.[sector.stateId] ?? null)
          : null,
      deliveryLimitedFraction,
      deliveryLimitedFreightClass,
      mothballed,
      buildQueueSummary,
      constructionInProgressAnchor,
      constructionOrderedAnchor,
    };
  });

  return {
    sectorDetails,
    totals: {
      byCountry,
      totalRevenue,
      totalMaintenanceCosts,
      totalGrowthCosts,
      totalSubsidyBenefit,
      totalSubsidyReceived,
      totalRivalPayout,
      revenueEffects: [...revenueEffectsByKey.values()],
      totalDominanceCost,
      totalGroupSupplyRebatePaid,
      totalGroupSupplyRebateReceived,
      totalRegulatoryBurden,
      totalLaborCosts,
      totalFreightCosts,
      totalFreightIncome,
      totalStoreGoodsCost,
    },
    wageBillAnchorPerTurnBySectorId,
    physicalRollups: {
      totalCapacityUnits,
      totalProducedUnits,
      totalSoldUnits,
      soldShareWeighted,
      soldShareWeight,
      settledSold,
      settledOffered,
      missingSettledSales,
      totalOwnSiteUnits,
      totalConstructionInProgressAnchor,
      mothballedSectorCount,
      buildingSectorCount,
      totalUnitsOnOrder,
    },
  };
}

export type SectorDetailsResult = ReturnType<typeof buildSectorDetails>;
export type SectorDetailRow = SectorDetailsResult["sectorDetails"][number];

/** The transition package as the sector row shows it; null when it does not apply. */
function transitionView(
  sector: CorporateSector,
  currentTurn: number,
  firstFundedTurn: number | undefined
) {
  if (firstFundedTurn == null || !transitionReliefEligible(sector)) return null;
  const effectiveTurn = currentTurn + 1;
  if (!inTransitionWindow(effectiveTurn, firstFundedTurn)) return null;
  return {
    reason:
      sector.cutoverTransition?.mismatched === true
        ? ("overBuilt" as const)
        : (sector.cutoverStruggling?.reason ?? ("losing" as const)),
    mothballed: sector.mothballed === true,
    turnsLeft: firstFundedTurn + TRANSITION_WINDOW_TURNS - effectiveTurn,
    freeConversion: freeTransitionConversion(sector, effectiveTurn, firstFundedTurn),
    converted: sector.cutoverConvertedAtTurn != null,
  };
}
