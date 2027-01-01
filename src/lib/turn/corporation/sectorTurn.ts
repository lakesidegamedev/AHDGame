import {
  appendSectorUpdateDirect,
  sectorProductOutput,
  stampFundedAccountsDirect,
  writeWorkforceAndTransitionFieldsDirect,
  settleSectorAccounts,
} from "@/lib/turn/corporation/settleSectorAccounts";
import { operatingCrewFactor } from "@/lib/societyPressures/rules/automation";
import { corporateGrowthWithPayables } from "./rules/corporateTaxPriority";
/**
 * Sector operations turn owned capacity into sales, jobs and operating profit.
 * processSector prices production, upkeep and policy effects while preserving payroll.
 */

import {
  specializationMaintenance,
  specializationPayrollModifier,
} from "@/lib/corporations/specialization/rules";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";

import type { CommodityType } from "@/lib/constants/commodities";
import {
  commodityMixWeights,
  mixWeightFor as mixWeightFrom,
} from "@/lib/market/rules/commodityMixWeights";
import { trendProductionPolicy, getRevenueMultiplier } from "@/lib/utils/productionPolicy";
import {
  calculateDailyGrowthCost,
  TURNS_PER_DAY,
  getDominanceGrowthCostMultiplier,
  getNationalDominanceGrowthCostMultiplier,
  getLogisticsShippingMultiplier,
  softCapEffectiveMargin,
  nextNegativeProductionCounter,
} from "@/lib/constants/corporations";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { isAutopilotRun } from "@/lib/corporations/autopilot";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";

import { sociMultiplier } from "@/lib/nationalization/concentration";
import { nationalizationProductivityFactor } from "@/lib/nationalization/transitionShock";

import { retainedLabourFactor } from "@/lib/automationPolicy/rules";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";

import { allInputsAvailable, computeMarketTiers } from "./sectorTurn/marketTiers";
import { computePlantsCapacity } from "./sectorTurn/plantsCapacity";
import { EMPTY_FUNDED_OUTPUT, fundedPlantsCapacity } from "./rules/fundedPlantsCapacity";
import { accumulateMarginModifiers, fundedInlineMargins } from "./sectorTurn/marginStack";
import { resolvePlantsRevenue } from "./sectorTurn/plantsRevenue";
import { computeGrowthAndRegulatory } from "./sectorTurn/sectorCosts";
import {
  getSectorTurnSharedCache,
  recordFundedHeadcount,
  sectorIdHex,
} from "./sectorTurnSharedCache";
import { MARKET_REALIZATION_DEVIATION_CAP } from "@/lib/market/capital";
import { getSectorTurnCache } from "./sectorTurn/turnCache";
import { resolveBuildQueueTurn, resolveFundedBuildQueueUnits } from "./sectorBuildQueueTurn";

import { resolveSectorGrowthPolicy } from "./sectorGrowthPolicy";
import {
  resolveSectorHeadcount,
  sectorReferenceWorkers,
  fundedPayrollShare,
  resolveSectorLabourEconomics,
  resolveSectorLabourProductionEffects,
} from "./sectorLabour";

import type { SectorUpdateOp } from "./types";
import { fundedSizeCostPp } from "@/lib/corporations/rules/fundedSizeCost";
import type { SectorTurnEnv, SectorTurnResult } from "./sectorTurnTypes";

import { resolveSectorFreightBillingLegs } from "./freightBillingTurn";
import { isExtractionStrategyZeroYield } from "@/lib/corporations/extractionStrategyAvailability";
import { noBuyerPhaseOutProgress } from "@/lib/extraction/capacityHaircut";

import { resolveSectorCapacityHaircut } from "./sectorCapacityHaircut";

export { computeSectorOutputUnits } from "./sectorOutputUnits";
export type { SectorTurnEnv, SectorTurnResult } from "./sectorTurnTypes";

import { computeIdleUpkeep } from "./sectorTurn/idleUpkeep";
import { isOperatingCapacityRestricted } from "@/lib/corporations/foreignOperations/operatingLimits";
import { contributionShare, nextLossRun } from "./rules/lossRun";
import { isStateScopedCommodity } from "@/lib/market/commodityMarketScope";
import { liftedThrottleBalance, throttleSoldUnits } from "./rules/demandThrottle";
import {
  needsOperatingCapacityBooks,
  nppOperatingCapacityTarget,
} from "./rules/nppOperatingCapacity";
import { idleCapacityRetirement, IDLE_RETIRE_GRACE_TURNS } from "./rules/idleCapacityRetirement";
import { plantCrewMaxDropPerTurn, plantCrewShare } from "./rules/plantRunShare";
import {
  PLANT_CREW_FLOOR_SHARE,
  PLANT_CREW_MAX_DROP_PER_TURN,
  RESTART_RUN_SHARE,
  PLANT_CREW_SUSTAINED_GLUT_MAX_DROP_PER_TURN,
  PLANT_CREW_SUSTAINED_GLUT_THROTTLE,
} from "@/lib/constants/capacityEconomy";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import { applyPlantChange } from "@/lib/corporations/wholePlants/rules";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { supportsCostPlusPricing, validCostPlusBasis } from "@/lib/market/costPlusPricing/rules";

import { shortagePolicyHeadroom } from "@/lib/market/commodityFixStages";
import {
  fundedPlantRunWithoutContracts,
  fundedSectorResult,
  type FundedReceipt,
} from "@/lib/market/producerMarket/fundedSectorRules";

const EMPTY_FUNDED_HEADCOUNT = { desiredWorkers: 0, workers: 0 };

const NEUTRAL_THROUGHPUT_RAW = {
  throughput: 1,
  bindingInput: null as CommodityType | null,
};

const EMPTY_BUILD_QUEUE: NonNullable<CorporateSector["buildQueue"]> = [];

const ZERO_IDLE_RETIREMENT = { streak: 0, retireFraction: 0 };

const UNUSED_TARIFF_MARKET = {
  tariffs: [],
  weights: { globalWeight: 0, nationalWeight: 0, localWeight: 0 },
  domesticMalus: 0,
};

function hasSingleOutput(supply: Partial<Record<CommodityType, number>> | undefined) {
  if (!supply) return true;
  let found = false;
  for (const commodity in supply) {
    if (!Object.hasOwn(supply, commodity) || !((supply[commodity as CommodityType] ?? 0) > 0))
      continue;
    if (found) return false;
    found = true;
  }
  return true;
}

/** Process one sector and append its persisted update to the turn collectors. */
function prepareProcessSector(
  env: SectorTurnEnv,
  corp: Corporation,
  sector: CorporateSector,
  corpSectorCount: number,
  sectorCurrencyCode: CurrencyCode | undefined,
  sectorFxRate: number,
  hasFundedReceipt = false,
  forceLegacyFundedRevenue = false,
  fundedReceipt?: FundedReceipt,
  sectorId = sectorIdHex(sector._id),
  corpId = sectorIdHex(corp._id)
) {
  const {
    lookups,
    turn,
    currentTurn,
    now,
    currentYear,
    commandEconomyEnabled,
    labour,
    market,
    wageIndexByState,
    automationIndexByState,
    labourDemandByState,
    pendingStrikeEvents,
    pendingCapacityBindingEvents,
    sectorOps,
  } = env;
  const sectorReceipt = fundedReceipt ?? env.fundedReceiptsBySectorId?.get(sectorId);
  const operatingSectorType = sector.sectorType;
  const turnCache = getSectorTurnCache(env);
  const { basePrices } = turnCache;
  const sharedCache = getSectorTurnSharedCache(lookups, env);
  const techEffects = (sharedCache?.techEffectsFor ?? turnCache.techEffectsFor)(corp, sector);
  // Normalize host-currency revenue to anchor currency. Recover corrupt values
  // here so NaN cannot spread through corporate totals and tax accruals.
  const rawSectorRevenue = Number.isFinite(sector.revenue) ? sector.revenue : 0;
  const sectorRevenueAnchor = readCorpEconomicAnchor(
    rawSectorRevenue,
    sectorCurrencyCode,
    sectorFxRate
  );

  const corpIsStateOwned = isStateOwned(corp);
  const embargoSuppressed =
    (lookups.corporateEmbargoSuppression?.size ?? 0) > 0 &&
    lookups.corporateEmbargoSuppression!.has(
      `${sector.countryId ?? corp.countryId}|${corp.countryId}`
    );
  const useTradeExposureEmbargo = lookups.embargoTradeExposureEnabled === true;
  const plantsEnabled = market.plantsEnabled;
  const fundedReceiptPath =
    env.isFunded === true && (hasFundedReceipt || sectorReceipt != null) && plantsEnabled;
  const explicitPlantCostsEnabled = plantsEnabled && market.explicitPlantCostsEnabled === true;
  const inlineFunded =
    fundedReceiptPath &&
    sectorReceipt != null &&
    (lookups.fundedValuationStage ?? 0) >= 1 &&
    !forceLegacyFundedRevenue;
  const skipLegacyMargin = inlineFunded && explicitPlantCostsEnabled;
  const growthPolicy = resolveSectorGrowthPolicy({
    corp,
    sector,
    currentYear,
    commandEconomyEnabled,
    sectorRevenueAnchor,
    plantsEnabled,
    embargoSuppressed,
    useTradeExposureEmbargo,
  });
  const {
    brakedTargetRate,
    newCurrentGrowthRate,
    perTurnGrowthRate,
    embargoLegacyMothball,
    embargoTradeExposureActive,
    newRevenue,
    preFlipNameplateRevenue,
  } = fundedReceiptPath
    ? growthPolicy
    : corporateGrowthWithPayables(growthPolicy, corp, sectorRevenueAnchor, plantsEnabled);
  const sectorCountryId = sector.countryId ?? corp.countryId;
  const automation = turnCache.automationFor(sectorCountryId);
  // Partition worlds: the WIDE balance leg this sector reads (margin
  // modifiers, throughput coupling) is its country's REACHABLE book - the
  // same book clearing fills it from - so a sector behind an embargo wall is
  // margin-priced and input-throttled against the market it actually trades
  // in. Modern worlds build no books → the worldwide aggregate, unchanged.
  const {
    wideBalances: wideCommodityBalances,
    foreignDemand,
    priceRatios: countryPriceRatios,
    primeRate,
  } = turnCache.countryFor(sectorCountryId);
  const stateBalances = lookups.rawStateBalances?.get(sector.stateId);
  const statePriceRatios = lookups.statePriceRatioByState?.get(sector.stateId);
  const sectorMarketSharePct = lookups.marketShareBySectorId.get(sectorId) ?? 0;
  // The owning corp's aggregate share of this (country, sectorType) across every
  // state. The per-cell share above is a LOCAL contest (50% threshold); a corp
  // can command a whole nation's sector while sitting under 50% in each state.
  // National share is a weighted average of the cell shares, so it is always
  // ≤ the largest cell - the national toll uses a LOWER threshold (30%) to bite
  // at all. Each toll is charged at the HARSHER of its local and national leg:
  // min() for the negative margin penalty, max() for the positive growth-cost
  // multiplier and regulatory burden. Absent lookup → national 0 → local-only.
  const nationalDominanceSharePct = lookups.nationalDominanceShareBySectorId?.get(sectorId) ?? 0;
  // Plants can still carry a trended growth rate from their legacy opening.
  const newGrowthCost =
    fundedReceiptPath && perTurnGrowthRate === 0 && preFlipNameplateRevenue >= 0
      ? 0
      : calculateDailyGrowthCost(
          preFlipNameplateRevenue,
          perTurnGrowthRate,
          primeRate,
          0,
          lookups.ceoBusinessAcumenByCorpId.get(corpId) ?? NEUTRAL_STAT
        ) *
        techEffects.growthCostMultiplier *
        (corpIsStateOwned
          ? 1
          : Math.max(
              getDominanceGrowthCostMultiplier(sectorMarketSharePct),
              getNationalDominanceGrowthCostMultiplier(nationalDominanceSharePct)
            ));

  // Calculate per-turn financials from daily amounts and state conditions.
  // Trend production policy level toward CEO-set target by 1 pt/turn
  const newPolicyLevel = trendProductionPolicy(
    sector.productionPolicyLevel ?? 0,
    sector.productionPolicy ?? 0
  );
  // Sustained-negative-production tracker: increments while negative,
  // decrements (floored at 0) while non-negative - no free reset.
  const newNegativeProductionTurns = nextNegativeProductionCounter(
    sector.negativeProductionSustainedTurns,
    newPolicyLevel
  );
  const revenueMultiplier = getRevenueMultiplier(newPolicyLevel);
  // Nationalization transition shock: a freshly state-owned sector produces at
  // a discount that recovers over NATIONALIZATION_TRANSITION_TURNS. Hits output
  // here (not the stored `newRevenue` base), so it fades back to full as the
  // window elapses. Private sectors are unaffected.
  // Live SOCI escalation for the owning country - drives the steady-state
  // overreach penalty below.
  const soeConcentrationMultiplier = corpIsStateOwned
    ? sociMultiplier(
        lookups.stateOwnershipConcentrationByCountry?.get(corp.countryOwnerId ?? "") ?? 0
      )
    : 1;
  // Transition uses the per-sector snapshot (the SOCI multiplier at taking
  // time), NOT live SOCI - so raising concentration later can't retroactively
  // deepen an already-settled sector's digestion. Absent ⇒ 1 (base shock).
  const nationalizationTransition = corpIsStateOwned
    ? nationalizationProductivityFactor(
        sector.nationalizedAtTurn,
        turn,
        sector.nationalizationTransitionMultiplier ?? 1
      )
    : 1;
  // v3 Phase 6: a sector with an active strike (persisted from a prior
  // turn's trigger - see the labour.unionsEnabled block below for where
  // strikes are triggered/resolved) has revenue throttled, not zeroed.
  // Checked on `labour.unionsEnabled` directly (not `wagesEnabled`):
  // LabourContext does not tie unionsEnabled to wagesEnabled, so this reads
  // `sector.strikeStartedAtTurn` regardless of wagesEnabled.
  const {
    outputFactor: labourOutputFactor,
    strikeMarginModifier,
    staffingFactor,
  } = sharedCache?.labourProductionFor(sector, sectorCountryId, sectorId) ??
  resolveSectorLabourProductionEffects(
    labour,
    sector,
    lookups.labourTightnessByState.get(sector.stateId),
    lookups.labourDemandWageIndexByState?.get(sector.stateId),
    sectorCountryId,
    sectorId
  );
  // Effective strategy rates, resolved once here and reused below by the
  // capacity haircut, price realization, and the blended commodity margin
  // modifiers (so non-standard strategies are priced against what the
  // sector actually produces/consumes).
  const strategy = sharedCache?.legacyStrategyFor(sector, env) ?? turnCache.strategyFor(sector);
  const strategyRates = strategy.rates;
  // No-buyer phase-out: a mine whose recipe has no leg its state can extract
  // put nothing on the clearing book, yet the deposit ramps kept crediting it
  // with output. Those ramps close for such mines over 24 turns from the
  // world's phase-out stamp. Every other sector reads 0 and is unchanged.
  const noBuyerPhaseOut =
    sector.sectorType === "extraction" &&
    isExtractionStrategyZeroYield(
      strategyRates,
      lookups.stateResourceCapacityByState.get(sector.stateId)
    )
      ? noBuyerPhaseOutProgress(lookups.extractionNoBuyerPhaseOutStartTurn, currentTurn)
      : 0;
  const { capacityUtil, capacityHaircutStartTurn, capacityHaircut } = resolveSectorCapacityHaircut(
    sector,
    lookups.extractionCapacityUtilBySector,
    currentTurn,
    noBuyerPhaseOut
  );
  const originalActivePercent = sector.activeCapacityPercent;
  const autopilotOperationEligible = isAutopilotRun(corp);
  const nppV6OperationEligible =
    corp.ceoType === "npp" &&
    !corp.caretakerCeo &&
    !corp.suspended &&
    !corp.ceoVacant &&
    lookups.engineSixCountries?.has(corp.countryId) === true;
  const operatingCapacityEligible =
    plantsEnabled &&
    !isOperatingCapacityRestricted(sector) &&
    (nppV6OperationEligible || autopilotOperationEligible) &&
    sector.sectorType !== "media" &&
    !corpIsStateOwned &&
    !corp.suspended &&
    !corp.ceoVacant &&
    corp.subsidiaryFormalizedAtTurn == null;
  const physicalInputsAvailable =
    !operatingCapacityEligible ||
    !market.throughputEnabled ||
    allInputsAvailable(
      strategyRates.demand,
      wideCommodityBalances,
      lookups.stateInputAvailabilityByState.get(sector.stateId),
      market.groupSupplyAvailabilityBySector?.get(sectorId) ??
        market.internalInputAvailabilityBySectorId?.get(sectorId),
      stateBalances
    );
  // ─── Market-tier realization legs (clearing / throughput / capital) ──────
  // Pure computation in `sectorTurn/marketTiers.ts`; the orchestrator only
  // threads its inputs and consumes the legs. Names are unchanged, so every
  // reader below sees exactly what it saw before.
  const skipLegacyMarket =
    fundedReceiptPath &&
    explicitPlantCostsEnabled &&
    (lookups.fundedValuationStage ?? 0) >= 1 &&
    !forceLegacyFundedRevenue;
  const skipLegacyThroughput =
    skipLegacyMarket && (!operatingCapacityEligible || physicalInputsAvailable);
  const skipLegacyCapital = skipLegacyMarket && (sector.capitalStock ?? 0) > 0;
  const governorLimit = market.governorCap ?? MARKET_REALIZATION_DEVIATION_CAP;
  const clearingRow = market.clearingEnabled ? market.clearingBySectorId?.get(sectorId) : undefined;
  const ignoresLegacyClearing =
    skipLegacyMargin && sector.sectorType !== "media" && !clearingRow?.productProjectId;
  // With no clearing, throughput or capital leg, only the ramp anchors remain.
  const neutralFundedMarket =
    sharedCache &&
    inlineFunded &&
    skipLegacyThroughput &&
    skipLegacyCapital &&
    (ignoresLegacyClearing || !clearingRow);
  const marketTiers = neutralFundedMarket
    ? null
    : computeMarketTiers({
        skipLegacyThroughput,
        skipLegacyCapital,
        sector,
        sectorId,
        market:
          ignoresLegacyClearing && clearingRow
            ? { ...market, clearingBySectorId: undefined }
            : market,
        priceRealization: strategy.priceRealization,
        priceRatioByCommodity: lookups.priceRatioByCommodity,
        stateInputAvailabilityByState: lookups.stateInputAvailabilityByState,
        strategySupply: strategyRates.supply,
        strategyDemand: strategyRates.demand,
        wideCommodityBalances,
        stateBalances,
        stateId: sector.stateId,
        currentTurn,
        preFlipNameplateRevenue,
        perTurnGrowthRate,
        eraUnitScale: lookups.eraUnitScale,
      });
  const clearing = marketTiers ? marketTiers.clearing : undefined;
  const clearingStartTurn = marketTiers
    ? marketTiers.clearingStartTurn
    : (sector.clearingStartTurn ?? undefined);
  const clearingFactor = marketTiers ? marketTiers.clearingFactor : 1;
  const priceRealization = marketTiers ? marketTiers.priceRealization : strategy.priceRealization;
  const throughputRaw = marketTiers ? marketTiers.throughputRaw : NEUTRAL_THROUGHPUT_RAW;
  const throughputStartTurn = marketTiers
    ? marketTiers.throughputStartTurn
    : (sector.throughputStartTurn ?? undefined);
  const throughputFactor = marketTiers
    ? marketTiers.throughputFactor
    : market.throughputEnabled
      ? Math.max(1, 1 - governorLimit)
      : 1;
  const governorCap = marketTiers ? marketTiers.governorCap : governorLimit;
  const nameplateUnits = marketTiers ? marketTiers.nameplateUnits : 0;
  const newCapitalStock = marketTiers ? marketTiers.newCapitalStock : 0;
  const capitalFactor = marketTiers ? marketTiers.capitalFactor : 1;
  const canSkipLegacyPlantRevenue =
    skipLegacyMargin &&
    sharedCache?.hasSupplierContracts(corpId) === false &&
    !market.contractProductionTargetBySectorId?.has(sectorId) &&
    (ignoresLegacyClearing || !clearing) &&
    !embargoTradeExposureActive &&
    newGrowthCost === 0;
  const needsRevenueEffects = lookups.revenueEffects?.enabled === true;
  const needsThrottleBooks =
    !canSkipLegacyPlantRevenue &&
    (!skipLegacyMargin || needsRevenueEffects || !!clearing || !!sector.soldByCommodity);
  const checkCapacity =
    operatingCapacityEligible &&
    sector.mothballed !== true &&
    needsOperatingCapacityBooks(originalActivePercent, sector.plantsPnl?.profit);
  const throttleLegBalance = needsThrottleBooks
    ? (commodity: CommodityType) =>
        isStateScopedCommodity(commodity)
          ? stateBalances?.get(commodity)
          : liftedThrottleBalance(
              wideCommodityBalances?.get(commodity) ??
                lookups.globalCommodityBalances?.get(commodity),
              foreignDemand?.get(commodity)
            )
    : undefined;
  // Resolve operation where allocated named demand and physical books are known.
  // NPP V6 and owner-enabled autopilot share this reversible rule; ordinary player
  // operation remains manual. Autopilot is owner-opted-in, so it does not depend on
  // the country's NPP autonomy tier. Neither may strand a buyer behind parked capacity.
  let operatingCapacityTarget: number | null = null;
  if (checkCapacity) {
    // One book per positive output leg. Built with a loop: the filter/map chain
    // this replaced allocated an entries array, a pair per commodity and a
    // filtered array per sector.
    const supplyRates = strategyRates.supply ?? {};
    const outputBooks: ({ supply: number; demand: number } | null | undefined)[] = [];
    for (const rawCommodity in supplyRates) {
      const commodity = rawCommodity as CommodityType;
      if (!((supplyRates[commodity] ?? 0) > 0)) continue;
      // The book the throttle leg reads, so parking and throttling agree on demand.
      outputBooks.push(
        isStateScopedCommodity(commodity)
          ? stateBalances?.get(commodity)
          : liftedThrottleBalance(
              wideCommodityBalances?.get(commodity) ??
                lookups.globalCommodityBalances?.get(commodity),
              foreignDemand?.get(commodity)
            )
      );
    }
    operatingCapacityTarget = nppOperatingCapacityTarget({
      eligible: true,
      mothballed: sector.mothballed === true,
      activePercent: originalActivePercent,
      demandThrottle: sector.demandThrottleFactor,
      measuredProfit: sector.plantsPnl?.profit,
      measuredTurn: sector.plantsPnl?.turn,
      currentTurn,
      contractDemand:
        market.contractProductionTargetBySectorId?.get(sectorId) ??
        (market.contractProductionTargetBySectorId ? 0 : undefined),
      outputBooks,
      physicalConstraintsClear:
        physicalInputsAvailable &&
        labourOutputFactor >= 1 &&
        capacityUtil.utilization >= 1 &&
        !lookups.activeDisasterEffectsByState.has(sector.stateId),
      constructionOrRetool: strategyRates.isTransitioning || (sector.buildQueue?.length ?? 0) > 0,
    });
  }
  // Plants tier: capacity is AUTHORITATIVE, not a haircut.
  //
  const fundedQueue = fundedReceiptPath && (lookups.fundedValuationStage ?? 0) >= 1;
  const buildQueueTurn =
    fundedQueue && !sector.buildQueue?.length
      ? null
      : (fundedQueue ? resolveFundedBuildQueueUnits : resolveBuildQueueTurn)({
          sector,
          currentTurn,
          plantsEnabled,
          currentYear,
          sectorCurrencyCode,
          sectorFxRate,
          eraUnitScale: lookups.eraUnitScale,
          preset: lookups.preset,
          worldBuildsSettledTurn: lookups.worldBuildsSettledTurn,
        });
  const isFlipTurn = buildQueueTurn ? buildQueueTurn.isFlipTurn : sector.plantsStartTurn == null;
  const existingQueue = buildQueueTurn ? buildQueueTurn.existingQueue : EMPTY_BUILD_QUEUE;
  const landedBuildUnits = buildQueueTurn ? buildQueueTurn.landedBuildUnits : 0;
  const landedBuildCostAnchor = buildQueueTurn ? buildQueueTurn.landedBuildCostAnchor : 0;
  const flipGrowthCreditOrder = buildQueueTurn ? buildQueueTurn.flipGrowthCreditOrder : null;
  const constructionInProgressAnchor = buildQueueTurn
    ? buildQueueTurn.constructionInProgressAnchor
    : (sector.constructionInProgressAnchor ?? 0);
  const capacityUnitPriceAnchor = buildQueueTurn ? buildQueueTurn.capacityUnitPriceAnchor : 0;
  let landedOrderCount = 0;
  if (!fundedQueue && plantsEnabled && existingQueue.length > 0) {
    for (const o of existingQueue) {
      if (o.onlineTurn <= currentTurn) landedOrderCount++;
    }
  }
  const plantsCapacityInput = {
    skipSettlementOwnedCapacity: fundedQueue && (sector.capitalStock ?? 0) > 0,
    sector,
    corp,
    activeCapacityPercent: operatingCapacityTarget,
    plantsEnabled,
    plantsMixPriceYield: strategy.plantsMixPriceYield,
    isFlipTurn,
    preFlipNameplateRevenue,
    strategySupply: strategyRates.supply,
    eraUnitScale: lookups.eraUnitScale,
    landedBuildUnits,
    landedBuildCostAnchor,
    capacityUnitPriceAnchor,
    newRevenue,
    currentTurn,
    governorRampTurns: market.governorRampTurns,
    worldGovernorAnchorTurn: market.worldGovernorAnchorTurn,
    governorGlide: market.governorGlide,
    embargoLegacyMothball,
    recessionCapacityFactor: lookups.recessionCapacityFactorByCountry?.get(sector.countryId ?? ""),
    wholePlants: lookups.wholePlantsOn === true,
  };
  const {
    mothballed,
    activeFraction,
    plantLedger,
    plantWearUnits,
    plantsOwnedCapacity,
    capacityBookAnchor,
    plantsMixPrice,
    storedOtherOpexAnchor,
    healedOpex,
    retoolCapacityRatio,
    priorProductionUnitRatio,
    plantsCapacity,
    plantsNameplateRevenue,
    plantsStartTurn,
    plantsRampLambda,
  } =
    (skipLegacyMargin ? fundedPlantsCapacity(plantsCapacityInput) : undefined) ??
    computePlantsCapacity(plantsCapacityInput);
  // ─── Margin stack (tariffs / subsidies / supply / policy) ────────────────
  // Pure computation in `sectorTurn/marginStack.ts`; the orchestrator only
  // threads its inputs and consumes the legs. Runs before the revenue
  // resolution because the P3.5 disaster split it owns feeds tonnage.
  const corpCountry = corp.countryId;
  const politicalBoard = lookups.politicalBoardByState?.get(sector.stateId);
  const marginInputs = sharedCache?.marginInputsFor(turnCache) ?? turnCache;
  const {
    disasterOutputFactor,
    effectiveDemand,
    commodityMod,
    surplusMod,
    exportPremiumMod,
    sectorTypeMatchMod,
    inflationMod,
    debtToGdpMod,
    deficitMod,
    stateMetricMargin,
    totalMarginMod,
    disasterMarginMod,
    nationalizedMarginPenalty,
    effectiveMargin,
    sprawlMod,
    dominanceMarginPenalty,
    fundedSizeLegs,
    revenueEffectLegs,
    dominanceCostPct,
    subsidyMod,
  } = (skipLegacyMargin ? fundedInlineMargins : accumulateMarginModifiers)({
    corp,
    sector,
    sectorId,
    corpId,
    tariffMarket:
      skipLegacyMargin && (!needsRevenueEffects || !!lookups.fundedTariffs)
        ? UNUSED_TARIFF_MARKET
        : env.isFunded === true && (hasFundedReceipt || sectorReceipt != null)
          ? turnCache.fundedTariffMarketFor(sectorCountryId, operatingSectorType)
          : turnCache.tariffMarketFor(sectorCountryId, operatingSectorType),
    subsidies:
      skipLegacyMargin && !needsRevenueEffects
        ? []
        : marginInputs.subsidiesFor(sectorCountryId, sector.stateId),
    lookups,
    sharedCache,
    turnCache: marginInputs,
    marginLevelTrimPp: turnCache.marginLevelTrimPp,
    disasterPenalty:
      sharedCache?.disasterPenaltyFor(sector) ?? turnCache.disasterPenaltyFor(sector),
    strategySupply: strategyRates.supply,
    strategyDemand: strategyRates.demand,
    strategyIsTransitioning: strategyRates.isTransitioning,
    isFunded: env.isFunded === true && (hasFundedReceipt || sectorReceipt != null),
    techEffects,
    sectorMarketSharePct,
    nationalDominanceSharePct,
    sectorCountryId,
    corpCountry,
    turn,
    currentTurn,
    plantsEnabled,
    plantsRampLambda,
    skipLegacyMargin,
    newNegativeProductionTurns,
    newPolicyLevel,
    embargoTradeExposureActive,
    soeConcentrationMultiplier,
    corpSectorCount,
    strikeMarginModifier,
    wideCommodityBalances,
    politicalBoard,
  });
  // Commodity treadmill fix stage 4: a plant at positive policy whose own
  // output clears into a deep shortage gets extra output AND input headroom.
  const policyHeadroomFactor = shortagePolicyHeadroom({
    stage: market.commodityFixStage,
    policyLevel: newPolicyLevel,
    supplyRates: strategyRates.supply,
    balances: wideCommodityBalances,
  });
  // ─── P3b extraction capacity + realized revenue ───────────────────────────
  // Pure computation in `sectorTurn/plantsRevenue.ts`; the orchestrator only
  // threads its inputs and consumes the legs. Names are unchanged.
  // Restart turn: the plant made nothing last turn (back from mothball, first
  // capacity just landed, or a full outage), so clearing has nothing of it on
  // the market this turn. It runs only RESTART_RUN_SHARE until real sales exist.
  const restarting =
    plantsEnabled && !mothballed && plantsCapacity > 0 && sector.producedUnits === 0;
  const restartRunShare = restarting ? RESTART_RUN_SHARE : 1;
  // A cold plant (no crew on site last turn) hires straight to its run; one
  // whose crew stayed through an outage keeps the gradual-layoff path.
  const coldRestart = restarting && (sector.workers ?? 0) <= 1;
  // Market rebuild 1b: a plant that keeps losing money on what it makes runs
  // less of it. Read from last turn's stored P&L; a missing or stale P&L, a
  // mothball or a restart holds the plant where it was.
  const priorPnl = sector.plantsPnl;
  const lossRunResult =
    plantsEnabled && explicitPlantCostsEnabled && !mothballed && !restarting
      ? nextLossRun({
          contribution:
            priorPnl && typeof priorPnl.turn === "number" && priorPnl.turn >= currentTurn - 1
              ? contributionShare(priorPnl, PLANT_CREW_FLOOR_SHARE)
              : null,
          priorShare: sector.lossRunShare,
          priorStreak: sector.lossRunStreak,
        })
      : null;
  const lossRunShare = lossRunResult ? lossRunResult.share : (sector.lossRunShare ?? 1);
  const lossRunStreak = lossRunResult ? lossRunResult.streak : (sector.lossRunStreak ?? 0);
  const emptyFundedOutput =
    skipLegacyMargin &&
    plantsCapacity === 0 &&
    newGrowthCost === 0 &&
    operatingSectorType !== "extraction" &&
    !embargoTradeExposureActive
      ? EMPTY_FUNDED_OUTPUT
      : undefined;
  let fundedPlantRun: ReturnType<typeof fundedPlantRunWithoutContracts> | undefined;
  if (!emptyFundedOutput && canSkipLegacyPlantRevenue) {
    const priorSoldUnits =
      sector.soldByCommodity && !hasSingleOutput(strategyRates.supply)
        ? throttleSoldUnits({
            producedUnits: sector.producedUnits,
            soldUnits: sector.soldUnits,
            soldByCommodity: sector.soldByCommodity,
            supplyRates: strategyRates.supply,
            priceRatioFor: (key) => {
              const commodity = key as CommodityType;
              return (
                (isStateScopedCommodity(commodity)
                  ? statePriceRatios?.get(commodity)
                  : countryPriceRatios?.get(commodity)) ??
                lookups.priceRatioByCommodity.get(commodity)
              );
            },
          })
        : sector.soldUnits;
    fundedPlantRun = fundedPlantRunWithoutContracts({
      nameplateUnits: mothballed ? 0 : plantsCapacity * activeFraction,
      activeFraction,
      extraction:
        operatingSectorType === "extraction"
          ? {
              utilization: capacityUtil.utilization,
              bindingResource: capacityUtil.bindingResource,
              priorUtilization: sector.capacityUtilization,
              plantsRampLambda,
              noBuyerPhaseOut,
              sectorId,
              corporationId: corpId,
              stateId: sector.stateId,
            }
          : undefined,
      disasterOutputFactor,
      policyLevel: newPolicyLevel,
      policyHeadroomFactor,
      nationalizationTransition,
      throughputFactor,
      techOutputMultiplier: turnCache.plantOutputMultiplierFor(sector, strategy, techEffects),
      labourOutputFactor,
      priorSoldUnits:
        priorSoldUnits == null ? priorSoldUnits : priorSoldUnits * priorProductionUnitRatio,
      priorProducedUnits:
        sector.producedUnits == null
          ? sector.producedUnits
          : sector.producedUnits * priorProductionUnitRatio,
      restartRunShare,
      lossRunShare,
    });
  }
  const skipLegacyRevenue = skipLegacyMarket;
  const {
    plantsExtractionHardMin,
    producedUnits,
    soldUnits,
    contractAchievableUnits,
    demandThrottleFactor,
    demandFill,
    embargoExportExposure,
    hourlyRevenue: realizedHourlyRevenue,
    capacityBindingEvent,
  } = emptyFundedOutput ??
  fundedPlantRun ??
  resolvePlantsRevenue({
    skipLegacyRevenue,
    restartRunShare,
    lossRunShare,
    sector,
    corp,
    strategySupply: strategyRates.supply,
    techEffects,
    plantsTechOutputMultiplier: skipLegacyRevenue
      ? turnCache.plantOutputMultiplierFor(sector, strategy, techEffects)
      : undefined,
    plantsEnabled,
    costPlusPricingEnabled:
      market.clearingEnabled &&
      explicitPlantCostsEnabled &&
      supportsCostPlusPricing(sector.sectorType) &&
      sector.pricingMode === "costPlus" &&
      validCostPlusBasis(sector.costPlusCostBasis),
    mothballed,
    nameplateUnits,
    activeFraction,
    plantsRampLambda,
    noBuyerPhaseOut,
    capacityUtil,
    capacityHaircut,
    capitalFactor,
    clearing,
    clearingEnabled: market.clearingEnabled,
    clearingFactor,
    clearingStartTurn,
    currentTurn,
    preset: lookups.preset,
    priceRealization,
    priceRatioByCommodity: lookups.priceRatioByCommodity,
    embargoLegacyMothball,
    embargoTradeExposureActive,
    exportIntensityByCountry: lookups.exportIntensityByCountry,
    preFlipNameplateRevenue,
    plantsNameplateRevenue,
    revenueMultiplier,
    nationalizationTransition,
    throughputFactor,
    labourOutputFactor,
    strategyIsTransitioning: strategyRates.isTransitioning,
    retoolCapacityRatio,
    priorProductionUnitRatio,
    disasterOutputFactor,
    newPolicyLevel,
    policyHeadroomFactor,
    plantsCapacity,
    plantsMixPrice,
    plantsStartTurn,
    governorCap,
    governorRampTurns: market.governorRampTurns,
    worldGovernorAnchorTurn: market.worldGovernorAnchorTurn,
    governorGlide: market.governorGlide,
    marketPlantsEnabled: market.plantsEnabled,
    contractProductionTargetBySectorId: market.contractProductionTargetBySectorId,
    // The same market each leg clears and realizes in (see clearing.ts):
    // state book for state-scoped outputs, else the sector's reachable book.
    throttleLegPriceRatio: needsThrottleBooks
      ? (commodity: CommodityType) =>
          isStateScopedCommodity(commodity)
            ? statePriceRatios?.get(commodity)
            : countryPriceRatios?.get(commodity)
      : undefined,
    throttleLegBalance: needsThrottleBooks ? throttleLegBalance : undefined,
    // The extraction "sold at least half" allowance reads the WIDE book. For a
    // country-scoped output that is the same reachable book the sold-out leg
    // reads, so it needs the same lift: an exporter's raw book pins demand to
    // its supply, and without the foreign-demand lift the allowance is always
    // zero however short the country's own buyers are.
    throttleWideBalance: needsThrottleBooks
      ? (commodity: CommodityType) =>
          liftedThrottleBalance(
            wideCommodityBalances.get(commodity),
            isStateScopedCommodity(commodity) ? 0 : foreignDemand?.get(commodity)
          )
      : undefined,
    throttleLegMixWeight: needsThrottleBooks
      ? (commodity: CommodityType) => {
          strategy.mixWeights ??= commodityMixWeights(strategyRates.supply, basePrices);
          return mixWeightFrom(strategy.mixWeights, commodity);
        }
      : undefined,
  });
  if (capacityBindingEvent) {
    pendingCapacityBindingEvents.push(capacityBindingEvent);
  }
  // Capacity the market persistently will not buy retires toward the size the
  // plant can sell (see rules/idleCapacityRetirement). It is applied to the
  // stock persisted for NEXT turn: this turn runs, staffs and bills the plant
  // it started with, and the paid basis and plant ledger shrink with the stock
  // so the per-unit book stays flat, exactly as depreciation does.
  const idleRetirement =
    fundedReceiptPath && (mothballed || activeFraction < 1 || demandThrottleFactor >= 1)
      ? ZERO_IDLE_RETIREMENT
      : idleCapacityRetirement({
          plantsEnabled,
          mothballed,
          activeFraction,
          demandThrottleFactor,
          demandFill,
          priorStreak: sector.demandIdleTurns,
          rampLambda: plantsRampLambda,
          nppRun: corp.ceoType === "npp",
          nppStructural:
            corp.ceoType === "npp" && lookups.engineSixCountries?.has(corp.countryId) === true,
        });
  const retainedCapacityShare = 1 - idleRetirement.retireFraction;
  // Whole plants: retirement is wear too, and it is the one path that may take
  // the last plant (a plant nobody buys from closes).
  const idleWholePlants =
    !fundedReceiptPath && plantWearUnits != null && plantLedger
      ? applyPlantChange(
          {
            capitalStock: plantsOwnedCapacity,
            plantUnitRemainder: plantLedger.plantUnitRemainder,
            plantWearUnits,
          },
          plantSizeForSector(sector),
          {
            lossUnits: plantsOwnedCapacity * idleRetirement.retireFraction,
            protectLastPlant: false,
          }
        )
      : null;
  const persistedOwnedCapacity = idleWholePlants
    ? idleWholePlants.capitalStock
    : plantsOwnedCapacity * retainedCapacityShare;
  const idleCapacityRetiredUnits = fundedReceiptPath
    ? plantsOwnedCapacity * idleRetirement.retireFraction
    : plantsOwnedCapacity - persistedOwnedCapacity;
  const persistedCapacityBookAnchor =
    capacityBookAnchor * (idleWholePlants ? idleWholePlants.bookRetention : retainedCapacityShare);
  const persistedPlantLedger = idleWholePlants
    ? {
        plantCount: idleWholePlants.plantCount,
        plantUnitRemainder: idleWholePlants.plantUnitRemainder,
      }
    : !fundedReceiptPath && idleRetirement.retireFraction > 0
      ? seedPlantLedger(sector, persistedOwnedCapacity)
      : plantLedger;
  // A released product venture lifts realized revenue for a few days, after
  // every market-microstructure leg (governor, clearing, embargo) has run, so
  // those legs keep pricing what the market actually cleared. Nameplate
  // revenue above (the headcount basis) is deliberately unboosted.
  const hourlyRevenue =
    realizedHourlyRevenue * (lookups.productVentureBoostBySectorId?.get(sectorId) ?? 1);
  // P1 units telemetry: the production-side legs of the chain above - the ones
  // that gate how much the sector can physically make. The remaining legs
  // (clearingRevenueLeg, embargoRevenueFactor) are sales-side and stay on the
  // dollar side of the identity documented on computeSectorOutputUnits.
  // Labour telemetry below reads raw state metrics directly; the political
  // board it also needs was hoisted next to the margin call above.
  const sectorMetrics = lookups.stateMetricsByState?.get(sector.stateId) ?? null;
  // Ahead of the labor-cost split below, so labor is workers x wage-per-worker.
  //
  // Explicit plants staff and pay the part of the active plant that is actually
  // scheduled to run (demand throttle x input throughput), with a crew floor so
  // a plant is never staffed at zero. A plant at a full run gets exactly 1.
  const plantCrew = explicitPlantCostsEnabled
    ? plantCrewShare({
        demandThrottleFactor: Math.min(demandThrottleFactor, restartRunShare),
        ramp: plantsRampLambda,
        floor: PLANT_CREW_FLOOR_SHARE,
        // A plant with no stored crew share is new: it has never hired anyone,
        // so it hires straight to its run instead of starting at a full crew
        // and shedding 2% a turn (ticket: new plants paid ~90% payroll at a
        // 33% run for their first turns).
        previous: coldRestart || sector.plantCrewShare == null ? 0 : sector.plantCrewShare,
        maxDropPerTurn: plantCrewMaxDropPerTurn({
          demandThrottleFactor,
          priorDemandIdleTurns: sector.demandIdleTurns,
          graceTurns: IDLE_RETIRE_GRACE_TURNS,
          normalMaxDrop: PLANT_CREW_MAX_DROP_PER_TURN,
          sustainedMaxDrop: PLANT_CREW_SUSTAINED_GLUT_MAX_DROP_PER_TURN,
          sustainedThrottle: PLANT_CREW_SUSTAINED_GLUT_THROTTLE,
        }),
      })
    : 1;
  const fundedHeadcount = env.fundedHeadcountBySectorId
    ? (env.fundedHeadcountBySectorId.get(sectorId) ?? EMPTY_FUNDED_HEADCOUNT)
    : undefined;
  const labourPerUnitFactor = retainedLabourFactor(
    operatingCrewFactor(sector, currentTurn, env.automationDisplacedByState !== undefined),
    automation.crewRetention
  );
  const crewRevenue = plantsNameplateRevenue * activeFraction * plantCrew;
  const hasFundedHeadcount = fundedHeadcount != null && fundedHeadcount.workers >= 0;
  const noReferenceCrew =
    skipLegacyMargin &&
    skipLegacyRevenue &&
    fundedHeadcount != null &&
    (fundedHeadcount.workers === 0 || crewRevenue === 0 || fundedHeadcount.desiredWorkers === 0) &&
    Number.isFinite(fundedHeadcount.desiredWorkers) &&
    Number.isFinite(crewRevenue);
  const {
    desiredWorkers,
    workers: computedWorkers,
    referenceDesiredWorkers,
  } = hasFundedHeadcount
    ? recordFundedHeadcount(
        env,
        sector,
        fundedHeadcount!,
        labourPerUnitFactor,
        noReferenceCrew
          ? 0
          : sectorReferenceWorkers({
              revenue: plantsEnabled ? crewRevenue : newRevenue,
              stateId: sector.stateId,
              rawWorkforceSkillByState: lookups.rawWorkforceSkillByState,
              politicalBoard,
              labourPerUnitFactor,
              econWorkerScale: lookups.econWorkerScaleByCountry?.get(sectorCountryId),
            })
      )
    : resolveSectorHeadcount({
        revenue: plantsEnabled ? crewRevenue : newRevenue,
        stateId: sector.stateId,
        rawWorkforceSkillByState: lookups.rawWorkforceSkillByState,
        politicalBoard,
        labourPerUnitFactor,
        econWorkerScale: lookups.econWorkerScaleByCountry?.get(sectorCountryId),
        staffingFactor,
        labourDemandByState,
        labourDemandWageIndexByState: env.labourDemandWageIndexByState,
        wageLevel: labour.wagesEnabled ? sector.wageLevel : 1,
        automationDisplacedByState: env.automationDisplacedByState,
        fundedHeadcount,
      });

  // Wanted staff the state could not supply are not paid (as in the producer path).
  const staffedShare = desiredWorkers > 0 ? computedWorkers / desiredWorkers : 0;
  // On a funded turn the crew is the funded run's, not the crew share's, so the
  // basis scales by the funded share to agree with what was actually paid.
  const fundedShare = env.fundedHeadcountBySectorId
    ? fundedPayrollShare({
        fundedDesiredWorkers: desiredWorkers,
        referenceDesiredWorkers,
      })
    : 1;
  const explicitPayrollBasis = (crewRevenue * staffedShare * fundedShare) / TURNS_PER_DAY;

  const specialization = skipLegacyMargin
    ? undefined
    : specializationMaintenance({
        revenue: hourlyRevenue,
        operatingMargin: effectiveMargin,
        payrollMargin: softCapEffectiveMargin(
          sector.profitMargin +
            totalMarginMod +
            nationalizedMarginPenalty -
            sectorTypeMatchMod +
            (corpIsStateOwned
              ? 0
              : specializationPayrollModifier(operatingSectorType, corp.type, corp.secondaryType))
        ),
      });
  const {
    maintenance: maintenanceBeforeSpecialization,
    sectorLaborCost,
    wagePerWorker,
    newUnionization,
    newWorkerExpectationIndex,
    newStrikeStartedAtTurn,
    newStrikeCooldownUntilTurn,
  } = resolveSectorLabourEconomics({
    explicitPlantCostsEnabled,
    marketRecoveryStage: market.marketRecoveryStage,
    payrollRates: sharedCache?.payrollRates,
    labour: explicitPlantCostsEnabled ? turnCache.labourWithWages : labour,
    sector,
    sectorId,
    sectorCountryId,
    currentTurn,
    currentYear,
    // Decision 18 diverts branch capacity from production; apply the same scale
    // to the commodity labour-cost basis, with deposit income covering branches.
    // Keep branch headcount, so wagePerWorker reflects the smaller commodity bill.
    hourlyRevenue: explicitPlantCostsEnabled ? explicitPayrollBasis : hourlyRevenue,
    // Staff are paid for the staffed share of the scheduled run of active
    // capacity (crew floor applies), even when its output cannot sell. This
    // neutral basis also removes the legacy margin cap on payroll.
    grossMaintenance: explicitPlantCostsEnabled
      ? explicitPayrollBasis
      : specialization!.payrollBasis,
    computedWorkers,
    techLaborCostMultiplier: techEffects.laborCostMultiplier,
    employerWageCostMultiplier: automation.wageCost,
    costOfLivingIndex: sectorMetrics?.economic?.costOfLiving?.value,
    unemploymentRate: sectorMetrics?.economic?.unemploymentRate?.value,
    wageIndexByState,
    automationIndexByState,
    pendingStrikeEvents,
  });
  // Apply operating savings after payroll has been priced at its existing basis.
  const maintenance = specialization
    ? maintenanceBeforeSpecialization - specialization.operatingSaving
    : 0;
  // ─── Growth cost (on realized revenue) + regulatory burden ────────────────
  // Pure computation in `sectorTurn/sectorCosts.ts`; names are unchanged.
  const {
    hourlyGrowthCost,
    regulatoryBurden,
    fundedRegulatoryBurdenRate,
    nameplateHourlyGrowthCost,
    nominalHourlyRevenue,
  } = computeGrowthAndRegulatory({
    corp,
    newGrowthCost,
    preFlipNameplateRevenue,
    hourlyRevenue,
    sectorMarketSharePct,
    nationalDominanceSharePct,
    dominanceShield: techEffects.dominanceShield,
    plantsEnabled,
    plantsRampLambda,
  });

  if (skipLegacyMargin && sectorReceipt) {
    const productOutput =
      lookups.productLinesV2Enabled && lookups.manufacturingProductByCorpId?.has(corpId)
        ? sectorProductOutput({
            lookups,
            corpId,
            sectorId,
            plantsEnabled,
            sector,
            producedUnits,
            plantsMixPrice,
            strategyRates,
            basePrices,
          })
        : null;
    const capitalBookAnchor = Math.round(sector.capitalBookAnchor ?? 0);
    const deliveryLimited = market.deliveryLimitedBySectorId?.get(sectorId);
    const sectorUpdate: Record<string, unknown> &
      Pick<Partial<CorporateSector>, "plantsPnl" | "internalSupplyReceipt"> = {};
    // Write into the final update in field order without building temporary
    // objects for every optional group on every funded plant.
    sectorUpdate.revenue = writeCorpEconomicLocal(
      plantsNameplateRevenue,
      sectorCurrencyCode,
      sectorFxRate
    );
    if (productOutput) {
      sectorUpdate.outputUnitsByCommodity = productOutput.outputUnitsByCommodity;
      sectorUpdate.outputAnchorByCommodity = productOutput.outputAnchorByCommodity;
      sectorUpdate.productQualityByCommodity = productOutput.productQualityByCommodity;
      sectorUpdate.productOutputCapacityUnits = plantsCapacity;
    }
    if (market.plantsEnabled && clearing?.productProjectId && clearing.productOutputTurn === turn) {
      sectorUpdate.productLineProjectId = clearing.productProjectId;
      sectorUpdate.productLineOutputTurn = clearing.productOutputTurn;
      sectorUpdate.productLineOutputUnitsByCommodity = clearing.projectOutputUnitsByCommodity ?? {};
      sectorUpdate.productLineSoldUnitsByCommodity = clearing.projectSoldUnitsByCommodity ?? {};
      sectorUpdate.productLineQualityByCommodity = clearing.projectQualityByCommodity ?? {};
    }
    sectorUpdate.contractAchievableUnits = Math.round(contractAchievableUnits * 100) / 100;
    sectorUpdate.currentGrowthRate = newCurrentGrowthRate;
    sectorUpdate.targetGrowthRate = 0;
    sectorUpdate.currentGrowthCost = 0;
    sectorUpdate.workers = computedWorkers;
    sectorUpdate.workersDesired = desiredWorkers;
    sectorUpdate.labourStaffingFactor = staffingFactor;
    sectorUpdate.productionPolicyLevel = newPolicyLevel;
    sectorUpdate.negativeProductionSustainedTurns = newNegativeProductionTurns;
    // Sprawl margin (pp) the turn applied, for the sector page (SOEs pay on the state's holdings).
    sectorUpdate.sprawlMarginPp = Math.round(sprawlMod * 100) / 100;
    sectorUpdate.countryId = sectorCountryId;
    // Surfaced to the corporation UI/API so a $0 sector reads as "suspended
    // by embargo" rather than looking like a bug.
    sectorUpdate.embargoSuspended = embargoSuppressed;
    // Under the trade-exposure model, the export-exposed revenue share the
    // embargo stripped this turn (0 under legacy mothball / when unembargoed).
    // Lets the UI show "trade-restricted - N% of output was exported".
    sectorUpdate.embargoExportExposure = embargoTradeExposureActive ? embargoExportExposure : 0;
    sectorUpdate.updatedAt = now;
    if (sector.sectorType === "extraction") {
      sectorUpdate.capacityUtilization = Math.round(capacityUtil.utilization * 1000) / 1000;
      sectorUpdate.capacityBindingResource = capacityUtil.bindingResource ?? null;
      sectorUpdate.capacityHaircutStartTurn = capacityHaircutStartTurn ?? null;
    }
    if (market.realizationEnabled && !market.clearingEnabled) {
      sectorUpdate.priceRealization = Math.round(priceRealization * 1000) / 1000;
    }
    if (market.capitalEnabled) {
      sectorUpdate.capitalUtilization =
        Math.round((plantsCapacity > 0 ? producedUnits / plantsCapacity : 0) * 1000) / 1000;
      sectorUpdate.capitalBookAnchor = capitalBookAnchor;
      sectorUpdate.operatingCapacityUnits = plantsCapacity;
      sectorUpdate.operatingCapacityTurn = currentTurn;
    }
    sectorUpdate.plantsStartTurn = plantsStartTurn ?? null;
    sectorUpdate.demandIdleTurns = idleRetirement.streak;
    sectorUpdate.lossRunShare = lossRunShare;
    sectorUpdate.lossRunStreak = lossRunStreak;
    sectorUpdate.plantCrewShare = plantCrew;
    sectorUpdate.idleCapacityRetiredUnits = idleCapacityRetiredUnits;
    if (market.throughputEnabled) {
      sectorUpdate.throughputStartTurn = throughputStartTurn ?? null;
    }
    if (deliveryLimited != null || typeof sector.deliveryLimitedFraction === "number") {
      sectorUpdate.deliveryLimitedFraction = Math.round((deliveryLimited ?? 0) * 1000) / 1000;
      sectorUpdate.deliveryLimitedFreightClass =
        deliveryLimited != null && deliveryLimited > 0
          ? (market.deliveryLimitedClassBySectorId?.get(sectorId) ?? null)
          : null;
    }
    sectorUpdate.laborCost = writeCorpEconomicLocal(
      sectorLaborCost * TURNS_PER_DAY,
      sectorCurrencyCode,
      sectorFxRate
    );
    sectorUpdate.effectiveMarginModelled = false;
    if (market.plantsEnabled) {
      const existingInternalReceipt = market.internalSupplyReceiptsBySectorId?.get(sectorId);
      const discountCostAnchor =
        (market.internalSupplyDiscountCostBySectorId?.get(sectorId) ?? 0) * TURNS_PER_DAY;
      sectorUpdate.internalSupplyReceipt = existingInternalReceipt
        ? { ...existingInternalReceipt, discountCostAnchor }
        : { turn: currentTurn, received: {}, reserved: {}, discountCostAnchor };
    }
    writeWorkforceAndTransitionFieldsDirect(
      sectorUpdate,
      sector,
      turn,
      newUnionization,
      wagePerWorker,
      newWorkerExpectationIndex,
      newStrikeStartedAtTurn,
      newStrikeCooldownUntilTurn
    );
    const inlineFreightBilling = resolveSectorFreightBillingLegs({
      market,
      sector,
      embargoLegacyMothball,
      currentTurn,
      sectorCurrencyCode,
      sectorFxRate,
      shippingCostMultiplier: corpIsStateOwned
        ? 1
        : getLogisticsShippingMultiplier(corp.logisticsStrength),
      buyerChargeOnly: true,
      extraTurnCharge: sectorReceipt.crossStateDeliveryCost ?? 0,
    });
    Object.assign(sectorUpdate, inlineFreightBilling.sectorUpdate);
    const updateDoc: SectorUpdateOp["updateOne"]["update"] = { $set: sectorUpdate };
    appendSectorUpdateDirect(
      sectorOps,
      sector,
      operatingCapacityTarget,
      originalActivePercent,
      updateDoc
    );
    const legacyInput: Parameters<typeof fundedSectorResult>[0] & Partial<SectorTurnResult> = {
      hourlyRevenue: 0,
      effectiveMargin: 0,
      costs: 0,
      hourlyGrowthCost,
      regulatoryBurden: 0,
      fundedSizeCostPp: fundedSizeCostPp({
        stateOwned: corpIsStateOwned,
        overheadStage: lookups.fundedOverheadStage ?? 0,
        overheadMod: fundedSizeLegs.overhead,
        sprawlMod: fundedSizeLegs.sprawl,
        dominancePenalty: fundedSizeLegs.dominance,
      }),
      fundedRegulatoryBurdenRate: embargoLegacyMothball ? 0 : fundedRegulatoryBurdenRate,
      fundedDominancePenaltyPp: dominanceCostPct > 0 ? -dominanceCostPct : fundedSizeLegs.dominance,
      fundedFreightCharge: inlineFreightBilling.charge,
      nameplateHourlyGrowthCost: embargoLegacyMothball ? 0 : nameplateHourlyGrowthCost,
      nameplateHourlyRevenue: nominalHourlyRevenue,
      // O1c: paid growth cost this turn (0 only under legacy mothball - froze, paid
      // nothing; the trade-exposure model keeps investing on the domestic remainder).
      growthInvestmentAnchor: embargoLegacyMothball ? 0 : hourlyGrowthCost,
      newCurrentGrowthRate,
      plantsUpkeepCost: 0,
      workers: computedWorkers,
      constructionInProgressAnchor,
      npvContribution: market.capitalEnabled ? capitalBookAnchor : 0,
      commodityMod: 0,
      surplusMod: 0,
      exportPremiumMod,
      macroMod: inflationMod + debtToGdpMod + deficitMod,
      stateMetricsCappedTotal: stateMetricMargin.cappedTotal,
      stateMetricsLegacyTotal: stateMetricMargin.legacyTotal,
      stateId: sector.stateId,
      countryId: sectorCountryId,
    };
    if (!embargoLegacyMothball) {
      if (
        lookups.revenueEffects?.enabled === true ||
        lookups.revenueEffects?.monopolyCharge === true
      ) {
        legacyInput.fundedRevenueLegs = revenueEffectLegs;
        legacyInput.fundedSubsidyPp = lookups.revenueEffects?.enabled === true ? subsidyMod : 0;
        const rivalPayout = lookups.sectorRedistribution?.creditBySectorId.get(sectorId) ?? 0;
        if (rivalPayout > 0) legacyInput.fundedRivalPayout = rivalPayout;
      }
      if (dominanceCostPct > 0) {
        legacyInput.fundedDominanceCostPct = dominanceCostPct;
      }
    }
    if (plantsMixPrice > 0) {
      legacyInput.outputMixPriceAnchor = plantsMixPrice;
    }
    const fundedResult = fundedSectorResult(legacyInput, sectorReceipt) as SectorTurnResult;
    stampFundedAccountsDirect(
      sector,
      currentTurn,
      currentYear,
      lookups.eraUnitScale,
      sectorId,
      sectorCurrencyCode,
      sectorFxRate,
      fundedResult,
      updateDoc,
      sectorReceipt,
      env.fundedValuationBySectorId,
      true
    );
    return { kind: "settled" as const, result: fundedResult };
  }
  // Idle upkeep charges owner-idle capacity at a fixed mix-based site cost.
  // Operating losses and temporary outages leave the unit cost unchanged.
  const { plantsUpkeepCost, plantsUpkeepMarginBasisLive, plantsUpkeepMarginBasisAnchor } =
    fundedReceiptPath
      ? {
          plantsUpkeepCost: 0,
          plantsUpkeepMarginBasisLive: sector.plantsUpkeepMarginBasisAnchor ?? 0,
          plantsUpkeepMarginBasisAnchor: sector.plantsUpkeepMarginBasisAnchor ?? 0,
        }
      : computeIdleUpkeep({
          sector,
          activeCapacityPercent: operatingCapacityTarget,
          plantsEnabled,
          mothballed,
          effectiveMargin,
          plantsMixPrice,
          plantsCapacity,
          producedUnits,
          plantsRampLambda,
          disasterOutputFactor,
          nationalizationTransition,
          plantsExtractionHardMin,
          throughputFactor,
          labourOutputFactor,
          demandThrottleFactor,
        });

  // Canonical freight billing (issue #897, gameConfig gate, default off):
  // last turn's state-scoped shipping money as this sector's own named legs,
  // ₳/turn. Charge rides `costs` and credit rides the returned revenue below;
  // both legs and the flag-off stale-clear behavior live in
  // `resolveSectorFreightBillingLegs`. Off ⇒ both 0 and no fields written.
  // Logistics strength (research grants it, the CEO's logistics budget grows
  // it) cuts the freight bill and the landed surcharge on out-of-state inputs.
  // Haul revenue is not discounted: it is what the haulier earns, not a cost.
  const shippingCostMultiplier = corpIsStateOwned
    ? 1
    : getLogisticsShippingMultiplier(corp.logisticsStrength);
  const freightBilling = resolveSectorFreightBillingLegs({
    market,
    sector,
    embargoLegacyMothball,
    currentTurn,
    sectorCurrencyCode,
    sectorFxRate,
    shippingCostMultiplier,
    buyerChargeOnly: fundedReceiptPath,
    extraTurnCharge: fundedReceiptPath ? (sectorReceipt?.crossStateDeliveryCost ?? 0) : 0,
  });
  return {
    kind: "context" as const,
    context: {
      basePrices,
      brakedTargetRate,
      capacityHaircutStartTurn,
      capacityUtil,
      capitalFactor,
      clearing,
      commodityMod,
      computedWorkers,
      constructionInProgressAnchor,
      contractAchievableUnits,
      corp,
      corpId,
      currentTurn,
      currentYear,
      debtToGdpMod,
      deficitMod,
      demandThrottleFactor,
      desiredWorkers,
      dominanceMarginPenalty,
      effectiveDemand,
      effectiveMargin,
      embargoExportExposure,
      embargoLegacyMothball,
      embargoSuppressed,
      embargoTradeExposureActive,
      existingQueue,
      explicitPlantCostsEnabled,
      flipGrowthCreditOrder,
      freightBilling,
      fundedRegulatoryBurdenRate,
      fundedSizeLegs,
      revenueEffectLegs,
      subsidyMod,
      dominanceCostPct,
      healedOpex,
      hourlyGrowthCost,
      hourlyRevenue,
      idleCapacityRetiredUnits,
      idleRetirement,
      idleWholePlants,
      inflationMod,
      labour,
      landedBuildUnits,
      landedOrderCount,
      lookups,
      lossRun: lossRunResult ?? { share: lossRunShare, streak: lossRunStreak },
      maintenance,
      market,
      mothballed,
      nameplateHourlyGrowthCost,
      newCapitalStock,
      newCurrentGrowthRate,
      newGrowthCost,
      newNegativeProductionTurns,
      newPolicyLevel,
      newStrikeCooldownUntilTurn,
      newStrikeStartedAtTurn,
      newUnionization,
      newWorkerExpectationIndex,
      nominalHourlyRevenue,
      now,
      operatingCapacityTarget,
      operatingSectorType,
      originalActivePercent,
      persistedCapacityBookAnchor,
      persistedOwnedCapacity,
      persistedPlantLedger,
      plantCrew,
      plantsCapacity,
      plantsEnabled,
      plantsMixPrice,
      plantsNameplateRevenue,
      plantsStartTurn,
      plantsUpkeepCost,
      plantsUpkeepMarginBasisAnchor,
      plantsUpkeepMarginBasisLive,
      priceRealization,
      producedUnits,
      regulatoryBurden,
      sector,
      sectorCountryId,
      sectorCurrencyCode,
      sectorFxRate,
      sectorId,
      sectorLaborCost,
      sectorOps,
      soldUnits,
      sprawlMod,
      staffingFactor,
      stateMetricMargin,
      strategyRates,
      surplusMod,
      throughputFactor,
      throughputRaw,
      throughputStartTurn,
      turn,
      wagePerWorker,
      wideCommodityBalances,
      totalMarginMod,
      disasterMarginMod,
      nationalizedMarginPenalty,
      activeFraction,
      retoolCapacityRatio,
      policyHeadroomFactor,
      shippingCostMultiplier,
      storedOtherOpexAnchor,
      isFlipTurn,
      preFlipNameplateRevenue,
      clearingFactor,
      clearingStartTurn,
      exportPremiumMod,
    },
  };
}
export type ProcessSectorStageContext = Extract<
  ReturnType<typeof prepareProcessSector>,
  { kind: "context" }
>["context"];

export function processSector(...args: Parameters<typeof prepareProcessSector>): SectorTurnResult {
  const prepared = prepareProcessSector(...args);
  if (prepared.kind === "settled") return prepared.result;
  const receipt = args[8] ?? args[0].fundedReceiptsBySectorId?.get(prepared.context.sectorId);
  return settleSectorAccounts(
    prepared.context,
    args[0].isFunded === true && (args[6] === true || receipt != null),
    receipt,
    args[0].fundedValuationBySectorId
  );
}

export function processFundedSector(
  env: SectorTurnEnv,
  corp: Corporation,
  sector: CorporateSector,
  corpSectorCount: number,
  sectorCurrencyCode: CurrencyCode | undefined,
  sectorFxRate: number,
  receipt: FundedReceipt,
  sectorId?: string,
  corpId?: string
): SectorTurnResult {
  return processSector(
    env,
    corp,
    sector,
    corpSectorCount,
    sectorCurrencyCode,
    sectorFxRate,
    true,
    false,
    receipt,
    sectorId,
    corpId
  );
}
