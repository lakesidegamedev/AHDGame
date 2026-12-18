import { loadNppForeignOperationMarkets } from "./npp/foreignOperationMarkets";
import { loadLatestStoreSales } from "@/lib/stores/loadStoreSales";
import {
  resolveCapexLivePriceMap,
  resolveLiveCapexBomShare,
  sectorBomLivePriceIndex,
} from "@/lib/corporations/rules/capexBom";
import { storeUnmetDailyUnits } from "@/lib/stores/rules/storeRules";
import { logger } from "@/lib/observability/logger";
import { recipeKey } from "@/lib/market/producerMarket/fundedRestartRules";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import {
  resolveShortageGrowthFinanceConfig,
  sectorBookPressure,
  shortageGrowthCashContributionLimit,
  type ShortageGrowthFinanceConfig,
  type ShortageGrowthFinanceConfigInput,
} from "@/lib/turn/npp/rules/shortageGrowthFinance";
import { wholePlantsOn } from "@/lib/corporations/wholePlants/rules";
import { loadGroupDirectionMembership } from "./npp/groupDirectionMembership";
import { ceoLevel } from "@/lib/corporations/rules/nppCeoCareer";
import { corporationLane } from "@/lib/corporations/caretakerCeo";
/**
 * NPP corporation decisions use shared market and funding observations.
 * processNppCorporationDecisions loads them and prepares corporation and sector writes.
 */
import {
  chargeConversionBudget,
  conversionBudgets as buildConversionBudgets,
} from "@/lib/market/producerMarket/transitionRules";
import {
  challengerBoost,
  computeSectorConcentration,
} from "@/lib/turn/npp/rules/sectorConcentration";
import { makeNppCorpDecision } from "@/lib/turn/npp/makeCorpDecision";
import { addDemandClaim, netUnmetDemandUnits } from "@/lib/turn/npp/rules/demandClaims";
import {
  createPaceLedger,
  createPricePersistence,
  loadPriorPriceSnapshots,
} from "@/lib/turn/npp/buildPacingShell";
import { demandClaimKeyOf, loadInFlightDemandClaims } from "@/lib/turn/npp/demandClaimsShell";
import { createLegGapReader } from "@/lib/turn/npp/rules/fundedCellGap";
import { loadFundedBuildDemand } from "@/lib/corporations/loadFundedBuildDemand";
import { strategyStateNeedsPersist } from "@/lib/turn/npp/rules/strategyCadence";
export { makeNppCorpDecision } from "@/lib/turn/npp/makeCorpDecision";
import {
  buildNppDecisionCashWrites,
  type NppFoundingCashWitness,
} from "@/lib/turn/npp/foundingCashLedger";
import type { Db, ObjectId } from "mongodb";
import { buildAutopilotProposalOps } from "./npp/autopilotProposals";
import type { Corporation, CorporateSector, State } from "@/lib/db/types";
import type { CorporationType } from "@/lib/constants/corporations";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import { netPerTurnDebtServiceAnchor } from "@/lib/bonds/corpBondCashflows";
import {
  buildActiveMarketBuckets,
  createPlacementSectorFacts,
  markMarketsActive,
  type PlacementSignals,
} from "@/lib/turn/npp/marketSignals";

export {
  sectorShortageScore,
  computeMacroProductionPolicy,
  type CommodityPriceRatioFn,
} from "@/lib/turn/npp/marketSignals";

import {
  cohortTailModulusEligible,
  criticalLogisticsStaggerEligible,
  glutStaggerEligible,
} from "@/lib/turn/npp/cohort";

export { GLUT_STATE_CHANGE_STAGGER, glutStaggerEligible } from "@/lib/turn/npp/cohort";
export {
  STRATEGY_SHIFT_MARGIN_TRIGGER,
  STRATEGY_SHIFT_MIN_ADVANTAGE,
  STRATEGY_SHIFT_PROFIT_SEEK_ADVANTAGE,
  strategyPriceScore,
} from "@/lib/turn/npp/strategyRetooling";
import { ceoArchetypeModifiers } from "@/lib/npp/ceoArchetype";
import {
  buildNppCorporationDecisionIndexes,
  nppDecisionCohortIds,
} from "@/lib/turn/npp/decisionSnapshotIndexes";

import { partitionOpenMarkets } from "@/lib/economy/queries/privateEnterpriseGate";

import type { ManufacturingProductProject } from "@/lib/products/manufacturingProject";

import { bucketKey } from "@/lib/market/marketBuckets";
import {
  computeStateControlledBuckets,
  loadNationalCorpIds,
} from "@/lib/nationalization/stateControlledBuckets";

import { resolvePlantBuildPriceScale } from "@/lib/corporations/rules/capacityEconomy";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  foundingInputAvailability,
  type FoundingRecipeWorld,
} from "@/lib/turn/npp/foundingRecipeChoice";

import { loadGroupDominanceSectorResolver } from "@/lib/corporations/groupDominanceSectors";
import type { BuildCapexTxInput } from "@/lib/corporations/capexTxLog";

import { buildNppNationalShareResolver } from "@/lib/turn/npp/nationalDominancePricing";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { buildNppPriceSignals } from "@/lib/turn/npp/priceSignals";
import type { RelocationPrimeBank } from "@/lib/corporations/issueRelocationBond";
import { loadNppBankRateSnapshot } from "@/lib/turn/npp/bankRateSnapshot";
import {
  buildNppProductProjectsV2,
  loadNppCostOfLivingByState,
  loadNppProductProjectsV2,
} from "@/lib/turn/npp/manufacturingProducts";

import {
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import { type NppOperatorObservation } from "@/lib/corporations/nppOperatorTelemetry/rules";
import {
  buildCapacityCompetitorIndex,
  makeCapacityCompetitorCounter,
  mergeCapacityObservations,
} from "@/lib/turn/npp/capacityDecisionTelemetry";

import type { NppCorpUpdateOp } from "./npp/nppCashWrite";
import type { NppReinvestmentCashWitness } from "./npp/reinvestmentCashLedger";

import { flushNppCapacityWriteback } from "@/lib/turn/npp/capacityWriteback";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";

import { loadNppBehaviorConfig } from "@/lib/turn/npp/behaviorConfig";
import { nppAutonomyAtLeast, withNppAutonomySnapshot } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_6_LEVEL, NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  boundNppConstructionFinanceCandidates,
  boundNppShortageGrowthFinanceCandidates,
  loadNppConstructionFundingPool,
  NPP_CONSTRUCTION_FINANCE_TERM_TURNS,
  selectNppConstructionFundingContext,
  createNppConstructionWorkingCapacity,
  type NppConstructionFinanceCandidate,
  type NppConstructionFinanceRequest,
} from "@/lib/turn/npp/nppConstructionFinance";
import { maybePushNppTechUnlock } from "@/lib/turn/npp/corpBehaviorConfig";
import type { LegacyTechContext } from "@/lib/techTree/rules/legacyTech";
import { loadLegacyTechContext } from "@/lib/corporations/techTree/legacyTechContext";
import {
  AUTOPILOT_ADVISORY_COPY,
  AUTOPILOT_MODIFIERS,
  advisoriesChanged,
  deriveAutopilotAdvisories,
  distressAdvisoryActive,
  advisoriesToNotify,
  isAutopilotRun,
} from "@/lib/corporations/autopilot";
import type { CorpAutopilotAdvisory } from "@/lib/db/types/corporation";
import { operatorPermissionsFor } from "@/lib/turn/npp/operatorPermissions";
import { operatorMay } from "@/lib/corporations/rules/operatorPolicy";
import { createNotifications } from "@/lib/notifications";
import {
  corpDailyGrossRevenueLocalFromSectors,
  corpTechPlantBasisFromSectors,
  corpTechCashFloorLocal,
} from "@/lib/corporations/dailyGrossRevenue";
import type { TechUnlockLedgerInput } from "@/lib/corporations/techTree/techUnlockLedger";
import { loadTechDiffusionSnapshot } from "@/lib/corporations/techTree/diffusion";
import {
  presetUsesTechDiffusion,
  type TechDiffusionSnapshot,
} from "@/lib/constants/techTree/diffusion";
import { loadFrontierResearchByLane } from "@/lib/corporations/techTree/frontierResearch";
import { loadNppPlacementSignals } from "@/lib/turn/npp/fragileMarketSupply";
import {
  buildMarketSaturationIndex,
  canFoundAsBuilder,
  cellUnmetDemandUnits,
  depositBoundSupplyMix,
  marketSaturationOf,
} from "@/lib/turn/npp/rules/marketSaturation";
import { getStrategy } from "@/lib/constants/sectorStrategies";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  resolveNppMarketEntryCredit,
  setNppMarketEntryReason,
  type NppMarketEntryDiagnostic,
} from "@/lib/turn/npp/entryDiagnostics";
import { createRelocationCreditBatch } from "@/simulation/engine/v2/relocationCreditBatch";

import { createFrontierEntryTurnState } from "@/lib/turn/npp/frontierEntryCandidate";
import type {
  NppCorpDecisionContext,
  NppPlantsContext,
  NppSectorUpdateDoc,
} from "@/lib/turn/npp/corpDecisionTypes";
import {
  loadNppCorporationBondLookups,
  type NppCorporationDecisionPreload,
} from "@/lib/turn/npp/nppCorporationBondLookups";
export type { NppPlantsContext } from "@/lib/turn/npp/corpDecisionTypes";

export { computeExtractionHeadroomByState } from "@/lib/turn/nppExtractionOpportunity";

import {
  NPP_GROWTH_MIN_SHORTAGE,
  NPP_GROWTH_MIN_UTILIZATION,
  NPP_GROWTH_MAX_STEP_OF_RUN,
  NPP_SHORTAGE_ENTRIES_PER_TURN,
  NPP_FOUNDING_DEPLOY_FRACTION,
  DEFAULT_ARCHETYPE,
} from "@/lib/turn/npp/nppCorporationTuning";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import { buildLocalRevenueShareLookup } from "@/lib/turn/npp/reinvestCandidatePool";
import { indexCandidateBuckets, indexStateIdsByCountry } from "@/lib/turn/npp/marketCandidates";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getCorporateSectorsCollection } from "@/lib/db/collections/corporateSectors";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { statesCollection } from "@/lib/db/repositories/states";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";

export {
  NPP_GROWTH_MIN_SHORTAGE,
  NPP_GROWTH_MIN_UTILIZATION,
  NPP_GROWTH_MAX_STEP_OF_RUN,
  NPP_SHORTAGE_ENTRIES_PER_TURN,
  NPP_FOUNDING_DEPLOY_FRACTION,
};

import { frozenRelocationDecisionPlan } from "./npp/frozenRelocationDecisionPlan";

async function processNppCorporationDecisionsFrozen(
  db: Db,
  turn: number,
  now: Date,
  techTreesEnabled = false,
  preloaded?: NppCorporationDecisionPreload,
  subhour?: Pick<NppCorporationDecisionPreload, "cohortParity" | "settledBudgetBasisByCorpId">
): Promise<Omit<Awaited<ReturnType<typeof processNppCorporationDecisions>>, "relocationBonds">> {
  if (!preloaded?.batchRelocationCredit && !subhour)
    return processNppCorporationDecisions(db, turn, now, techTreesEnabled, preloaded, subhour);
  return frozenRelocationDecisionPlan(db, turn, async () => {
    const { relocationBonds, ...output } = await processNppCorporationDecisions(
      db,
      turn,
      now,
      techTreesEnabled,
      preloaded,
      subhour
    );
    return { output, bonds: relocationBonds ?? [] };
  });
}

export { processNppCorporationDecisionsFrozen as processNppCorporationDecisions };

async function processNppCorporationDecisions(
  db: Db,
  turn: number,
  now: Date,
  techTreesEnabled: boolean = false,
  preloaded?: NppCorporationDecisionPreload,
  subhour?: Pick<NppCorporationDecisionPreload, "cohortParity" | "settledBudgetBasisByCorpId">
): Promise<{
  relocationBonds?: import("@/lib/db/types").Bond[];
  corpUpdates: NppCorpUpdateOp[];
  sectorUpdates: Array<{
    filter: { _id: ObjectId };
    update: NppSectorUpdateDoc;
  }>;
  newSectors: Array<Omit<CorporateSector, "_id"> & { _id: ObjectId }>;
  divestedSectorIds: ObjectId[];
  techLedger: TechUnlockLedgerInput[];
  foundingCashWitnesses?: NppFoundingCashWitness[];
  reinvestmentCashWitnesses?: NppReinvestmentCashWitness[];
  manufacturingProductProjects: ManufacturingProductProject[];
  constructionFinanceRequests: NppConstructionFinanceRequest[];
  constructionFinanceCandidateCount: number;
  constructionFinanceBacklogCount: number;
}> {
  // Player corps on autopilot ride the same brain; see isAutopilotRun.
  const eligibleNppCorps = preloaded
    ? preloaded.corporations.filter(
        (corp) => (corp.ceoType === "npp" && corp.suspended !== true) || isAutopilotRun(corp)
      )
    : (
        await (
          await getCorporationsCollection(db)
        )
          .find(
            {
              $or: [
                { ceoType: "npp", suspended: { $ne: true } },
                { autopilot: { $exists: true }, suspended: { $ne: true } },
              ],
            },
            { projection: SETTLEMENT_HISTORY_EXCLUDED }
          )
          .toArray()
      ).filter((corp) => corp.ceoType === "npp" || isAutopilotRun(corp));
  const parity = preloaded?.cohortParity ?? subhour?.cohortParity;
  if (parity && preloaded && !preloaded.globalSectors) {
    throw new Error("NPP cohort decisions require preloaded world sectors");
  }
  const nppCorps = parity
    ? eligibleNppCorps.filter((corp) =>
        cohortTailModulusEligible(corp._id.toString(), parity.remainder, parity.modulus)
      )
    : eligibleNppCorps;

  const corpUpdates: NppCorpUpdateOp[] = [];
  const allSectorUpdates: Array<{
    filter: { _id: ObjectId };
    update: NppSectorUpdateDoc;
  }> = [];
  const newSectors: Array<Omit<CorporateSector, "_id"> & { _id: ObjectId }> = [];
  const allDivestedSectorIds: ObjectId[] = [];
  const techLedger: TechUnlockLedgerInput[] = [];
  const foundingCashWitnesses: NppFoundingCashWitness[] = [];
  const decisionCashOps: NppCorpUpdateOp[] = [];
  const operatorObservations: NppOperatorObservation[] = [];

  if (nppCorps.length === 0)
    return {
      corpUpdates,
      sectorUpdates: allSectorUpdates,
      newSectors,
      divestedSectorIds: allDivestedSectorIds,
      techLedger,
      manufacturingProductProjects: [],
      constructionFinanceRequests: [],
      constructionFinanceCandidateCount: 0,
      constructionFinanceBacklogCount: 0,
    };

  const { corporationIds: corpIds, ceoNppIds } = nppDecisionCohortIds(nppCorps);
  // Extraction headroom and the conversion allowance use both cohorts' sectors.
  const [allSectors, ceoNpps, commodityPriceDocs, states] = await Promise.all([
    (await getCorporateSectorsCollection(db))
      .find(
        { corporationId: { $in: corpIds } },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            stateId: 1,
            countryId: 1,
            sectorType: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            transitionStartTurn: 1,
            capitalStock: 1,
            capacityBookAnchor: 1,
            buildQueue: 1,
            plantsPnl: 1,
            revenue: 1,
            realizedRevenue: 1,
            profit: 1,
            profitMargin: 1,
            activeCapacityPercent: 1,
            productionPolicyLevel: 1,
            productionPolicy: 1,
            targetGrowthRate: 1,
            currentGrowthCost: 1,
            producedUnits: 1,
            soldUnits: 1,
            soldFraction: 1,
            retoolRescaleApplied: 1,
            mothballed: 1,
            embargoSuspended: 1,
            producerSettlement: 1,
            producerZeroSalesTurns: 1,
            fundedLowSaleTurns: 1,
            pnlLossTurns: 1,
            manualReactivatedTurn: 1,
            transitionCooldownUntilTurn: 1,
            nationalizedAtTurn: 1,
            demandThrottleFactor: 1,
            lowFillTurns: 1,
            forSale: 1,
            constructionFinancing: 1,
            wageLevel: 1,
            demandIdleTurns: 1,
            cutoverTransition: 1,
            cutoverStruggling: 1,
            cutoverConvertedAtTurn: 1,
            effectiveProfitMargin: 1,
            parentDirectedStrategy: 1,
            otherOpexPerUnitAnchor: 1,
            capacityUtilization: 1,
            nppFoundedTurn: 1,
            plantsStartTurn: 1,
            constructionInProgressAnchor: 1,
            operatingCapacityUnits: 1,
            pricingPosture: 1,
            effectivePosture: 1,
            pricingMode: 1,
          },
        }
      )
      .toArray(),
    ceoNppIds.length > 0
      ? (await getNppsCollection(db))
          .find({ _id: { $in: ceoNppIds } }, { projection: { personality: 1, ceoTrackRecord: 1 } })
          .toArray()
      : Promise.resolve([]),
    commodityPricesCollection(db)
      .find(
        {},
        {
          projection: {
            commodity: 1,
            globalDemand: 1,
            globalSupply: 1,
            globalPrice: 1,
            basePrice: 1,
            stateDemand: 1,
            stateSupply: 1,
            statePrices: 1,
            nationalPrices: 1,
            reachablePrices: 1,
            nationalDemand: 1,
            nationalSupply: 1,
            turn: 1,
            stateInputAvailability: 1,
            statePlacedSupply: 1,
          },
        }
      )
      .toArray(),
    preloaded?.states
      ? Promise.resolve([...preloaded.states])
      : statesCollection(db)
          .find({}, { projection: { _id: 1, countryId: 1 } })
          .toArray(),
  ]);
  const { archetypeByNppId, sectorsByCorp, priceByCommodity } = buildNppCorporationDecisionIndexes(
    ceoNpps,
    allSectors,
    commodityPriceDocs
  );
  const trackRecordByNppId = new Map(
    ceoNpps.map((npp) => [npp._id.toString(), npp.ceoTrackRecord])
  );
  const { priceRatioOf, statePriceRatioOf, stateDemandOf, stateInputAvailabilityOf } =
    buildNppPriceSignals(priceByCommodity);

  // All independent cohort reads run together instead of three sequential waterfalls.
  const [placementSignals, openMarketPartition, nationalCorpIds, globalSectors, strategyGate] =
    await Promise.all([
      loadNppPlacementSignals(
        db,
        turn,
        [...(preloaded?.globalSectors ?? allSectors)],
        statePriceRatioOf,
        preloaded?.globalSectors,
        preloaded?.corporations,
        preloaded?.fxByCurrency
      ),
      partitionOpenMarkets(db, states),
      preloaded
        ? Promise.resolve(
            new Set(
              preloaded.corporations
                .filter((corp) => corp.countryOwnerId != null)
                .map((corp) => corp._id.toString())
            )
          )
        : loadNationalCorpIds(db),
      preloaded?.globalSectors
        ? Promise.resolve([...preloaded.globalSectors])
        : (await getCorporateSectorsCollection(db))
            .find(
              {},
              {
                projection: {
                  stateId: 1,
                  countryId: 1,
                  sectorType: 1,
                  revenue: 1,
                  realizedRevenue: 1,
                  corporationId: 1,
                  nationalizedAtTurn: 1,
                  mothballed: 1,
                  // Where each method already runs, for technology diffusion.
                  strategyId: 1,
                  capitalStock: 1,
                  // Physical saturation per cell: see rules/marketSaturation.
                  demandThrottleFactor: 1,
                  capacityBookAnchor: 1,
                  buildQueue: 1,
                  // Funded worlds read sell-through from the receipt instead.
                  "producerSettlement.worldEpoch": 1,
                  "producerSettlement.offeredUnits": 1,
                  "producerSettlement.soldUnits": 1,
                },
              }
            )
            .toArray(),
      // Cohort-wide kill switch, read once. Absent means ON.
      (await getGameStateCollection(db)).findOne(
        { _id: "current" },
        {
          projection: {
            nppCorpStrategyEnabled: 1,
            frontierEntryExperimentEnabled: 1,
            worldEpochId: 1,
            producerOpening: 1,
            currentYear: 1,
            startingYear: 1,
            currentTurn: 1,
            preset: 1,
          },
        }
      ),
    ]);
  placementSignals.stateDemandOf = stateDemandOf;
  placementSignals.stateInputAvailabilityOf = stateInputAvailabilityOf;
  // The whole cohort ranks the same candidate buckets, so the price-derived
  // shortage scores are resolved once for the turn instead of per corp. Market
  // room stays live inside the scan: founding claims move it during the pass.
  placementSignals.sectorFacts = createPlacementSectorFacts();

  // Every region of a country that permits private enterprise, crossed with
  // every lane, is a candidate market. Nothing about a bucket is stored.
  const { open: openStates, blocked } = openMarketPartition;
  const candidatesByCountry = indexCandidateBuckets(indexStateIdsByCountry(openStates));
  const countryOfState = new Map(states.map((state) => [state._id, state.countryId]));
  const foreignMarketsByCorp = await loadNppForeignOperationMarkets(
    db,
    turn,
    nppCorps,
    preloaded?.corporations
  );
  // Funded-market transition window, for AI use of the free conversion.
  const transitionFirstFundedTurn =
    strategyGate?.producerOpening &&
    strategyGate.producerOpening.worldEpoch === strategyGate.worldEpochId
      ? strategyGate.producerOpening.turn + 1
      : undefined;
  // The funded world's epoch: NPP demand readings use funded sell-through there.
  const fundedWorldEpoch =
    transitionFirstFundedTurn != null ? (strategyGate?.worldEpochId ?? undefined) : undefined;
  const stateControlled = computeStateControlledBuckets(globalSectors, nationalCorpIds);
  placementSignals.activeMarketBuckets = buildActiveMarketBuckets(globalSectors);
  placementSignals.inPassFoundingsByCell = new Map<string, number>();
  const saturationIndex = buildMarketSaturationIndex(globalSectors, fundedWorldEpoch);
  // The index is a snapshot of this turn's sectors and nothing in the pass
  // writes it, so a cell's saturation is one number for the whole cohort. The
  // entry scan asks for it on every candidate of every corporation. The
  // `excluding` form is a single plant's own view and stays uncached.
  const saturationByCell = new Map<string, number | null>();
  placementSignals.marketSaturationOf = (cell, excluding) => {
    if (excluding) return marketSaturationOf(saturationIndex, cell, excluding, fundedWorldEpoch);
    const key = bucketKey(cell.stateId, cell.sectorType);
    const cached = saturationByCell.get(key);
    if (cached !== undefined) return cached;
    const value = marketSaturationOf(saturationIndex, cell);
    saturationByCell.set(key, value);
    return value;
  };
  // Last turn's state and national books, already loaded as price docs.
  // Same-type NPP builders per country, for the essential-shortage valve.
  const sameTypeNpp = new Set<string>();
  for (const corp of eligibleNppCorps) {
    if (
      !canFoundAsBuilder({
        ceoType: corp.ceoType,
        autopilotRun: isAutopilotRun(corp),
        suspended: corp.suspended,
        liquidCapital: corp.liquidCapital,
        strategyId: corp.nppStrategy?.id,
      })
    ) {
      continue;
    }
    sameTypeNpp.add(`${corp.countryId}|${corp.type}`);
    if (corp.secondaryType) sameTypeNpp.add(`${corp.countryId}|${corp.secondaryType}`);
  }
  placementSignals.hasSameTypeNppIn = (countryId, sectorType) =>
    sameTypeNpp.has(`${countryId}|${sectorType}`);
  // Batch independent DB lookups needed for gap, pacing, prior prices, and V2 plant state.
  const [demandClaims, fundedBook, storeSalesLast, priorPrices, manufacturingProductProjectState] =
    await Promise.all([
      loadInFlightDemandClaims(db, countryOfState, turn, preloaded?.globalSectors),
      loadFundedBuildDemand(
        db,
        strategyGate?.worldEpochId
          ? { currentTurn: turn, worldEpochId: strategyGate.worldEpochId }
          : null
      ),
      strategyGate?.worldEpochId
        ? loadLatestStoreSales(db, strategyGate.worldEpochId, turn)
        : Promise.resolve(null),
      loadPriorPriceSnapshots(db, commodityPriceDocs),
      loadNppProductProjectsV2(db, nppCorps),
    ]);
  // Queued capacity as the pass found it; the pace ledger counts this pass's
  // grants itself.
  const inFlightAtStart = new Map(demandClaims);
  const legGap = createLegGapReader({
    fundedRows: fundedBook?.rows ?? null,
    priceDocOf: (commodity) => priceByCommodity.get(commodity),
    isStateScoped: isStateScopedCommodity,
  });
  const gapMemo = new Map<string, { unmet: number | null; claimKey: string }>();
  const readGap = (
    cell: Parameters<NonNullable<PlacementSignals["unmetDemandUnitsOf"]>>[0],
    options: Parameters<NonNullable<PlacementSignals["unmetDemandUnitsOf"]>>[1]
  ) => {
    const strategyId = options?.strategyId ?? null;
    const memoKey = `${cell.countryId}|${cell.stateId}|${cell.sectorType}|${strategyId ?? ""}|${options?.aggregate ?? "mean"}`;
    const cached = gapMemo.get(memoKey);
    if (cached) return cached;
    // The mix the new plant would actually run: its founding strategy, else the
    // sector default (getStrategy falls back to it).
    const fullMix = getStrategy(cell.sectorType, strategyId ?? "").supply;
    const supplyMix = depositBoundSupplyMix(
      fullMix,
      cell,
      placementSignals.extractionResourceHeadroomOf
    );
    // A mine whose state holds none of the mix's resources has no room at all.
    const noDepositLeft = Object.keys(fullMix).length > 0 && Object.keys(supplyMix).length === 0;
    const value = {
      unmet: noDepositLeft
        ? 0
        : cell.sectorType === "retail"
          ? // Stores make nothing: their gap is household demand routed to stores
            // that the state's stores could not serve last turn, in daily capacity units.
            storeSalesLast
            ? storeUnmetDailyUnits(storeSalesLast.sales.coverageByState, cell.stateId)
            : null
          : cellUnmetDemandUnits({
              supplyMix,
              aggregate: options?.aggregate,
              gapFor: (commodity) => legGap(commodity, cell),
            }),
      claimKey: demandClaimKeyOf({ ...cell, strategyId }),
    };
    gapMemo.set(memoKey, value);
    return value;
  };
  // Per-turn ceiling on new NPP capacity per gap and per country and lane, and
  // the persisted-price gate on founding (rules/buildPacing).
  const paceLedger = createPaceLedger({
    gapKeyOf: demandClaimKeyOf,
    grossUnmetOf: (cell, options) => readGap(cell, options).unmet,
    inFlightOf: (gapKey) => inFlightAtStart.get(gapKey) ?? 0,
  });
  placementSignals.priceSignalPersistedOf = createPricePersistence(priceByCommodity, priorPrices);
  placementSignals.paceRoomUnitsOf = (cell, pending, options) =>
    paceLedger.roomOf(cell, pending, options);
  placementSignals.claimDemandUnits = (cell, units) => {
    addDemandClaim(demandClaims, demandClaimKeyOf(cell), units);
    paceLedger.grant(cell, units);
  };
  placementSignals.unmetDemandUnitsOf = (cell, options) => {
    const { unmet, claimKey } = readGap(cell, options);
    return netUnmetDemandUnits(unmet, demandClaims.get(claimKey));
  };

  // Rival index for capacity-decision telemetry, off the already-loaded
  // `globalSectors` snapshot: no turn-path reads. See capacityDecisionTelemetry.
  const competitorsByBucket = buildCapacityCompetitorIndex(globalSectors);
  const cellCompetitorCount = makeCapacityCompetitorCounter(competitorsByBucket);
  placementSignals.competitorCountOf = (cell) =>
    cellCompetitorCount(cell.stateId, cell.sectorType, "");
  // Sector concentration off the same snapshot, so reinvestment can lean growth
  // toward the firms behind a dominant leader. No extra read.
  const concentrationBySector = computeSectorConcentration(
    globalSectors.map((s) => ({
      sectorType: s.sectorType,
      corporationId: s.corporationId.toString(),
      weight: s.capitalStock ?? 0,
    }))
  );

  // Local revenue share per sector, built once for the cohort's reinvest pricing.
  const localShareOf = buildLocalRevenueShareLookup(globalSectors);

  const plantsEnabled = manufacturingProductProjectState.plantsEnabled;
  let plants: NppPlantsContext | undefined;
  let conversionPaceShare = 0;
  let fundedRestartStage = 0;
  let productFillStage = 0;
  let captiveDeliveryStage = 0;
  let shortageGrowthFinanceConfig: ShortageGrowthFinanceConfig | null = null;
  let bankRates: RelocationPrimeBank[] | undefined;
  const cohortCountryIds = [...new Set(nppCorps.map((c) => c.countryId))];

  // Batch independent plant, tech, FX, behavior config, bond lookup, group, and autonomy reads.
  const [
    plantsBundle,
    techBundle,
    exchangeRateDocs,
    valuationFx,
    behaviorConfig,
    bondLookups,
    groupMembership,
    engineSixByCountry,
  ] = await Promise.all([
    plantsEnabled
      ? Promise.all([
          loadNppBankRateSnapshot(db, cohortCountryIds),
          loadNppCostOfLivingByState(db),
          gameConfigCollection<
            {
              commandEconomyEnabled?: boolean;
              producerConversionPaceShare?: number;
              producerFundedRestartStage?: number;
              wholePlantsStage?: number;
              producerCaptiveDeliveryStage?: number;
              nppDividendAfterTaxStage?: number;
              nppGrowthPerProductFillStage?: number;
              plantBuildPriceScale?: number;
              capexLiveBomStage?: number;
              capexLiveBomStartTurn?: number;
              materialCapexStage?: number;
            } & ShortageGrowthFinanceConfigInput
          >(db).findOne(
            { _id: "default" as never },
            {
              projection: {
                commandEconomyEnabled: 1,
                producerConversionPaceShare: 1,
                producerFundedRestartStage: 1,
                wholePlantsStage: 1,
                producerCaptiveDeliveryStage: 1,
                nppShortageGrowthFinanceStage: 1,
                nppDividendAfterTaxStage: 1,
                nppGrowthPerProductFillStage: 1,
                plantBuildPriceScale: 1,
                capexLiveBomStage: 1,
                capexLiveBomStartTurn: 1,
                materialCapexStage: 1,
                nppShortageGrowthFinanceCandidateLimit: 1,
                nppShortageGrowthFinanceMaxPaybackTurns: 1,
                nppShortageGrowthFinanceMaxExposureProfitTurns: 1,
              },
            }
          ),
          loadWorldEraUnitScale(db),
          loadGroupDominanceSectorResolver(
            db,
            turn,
            preloaded?.corporations,
            preloaded?.globalSectors
          ),
        ])
      : Promise.resolve(null),
    techTreesEnabled
      ? Promise.all([
          loadFrontierResearchByLane(db, techTreesEnabled),
          presetUsesTechDiffusion(strategyGate?.preset)
            ? loadTechDiffusionSnapshot(db, { sectors: globalSectors })
            : Promise.resolve(undefined),
          loadLegacyTechContext(db, {
            startingYear: strategyGate?.startingYear ?? STARTING_YEAR,
          }),
        ])
      : Promise.resolve(null),
    exchangeRatesCollection(db).find({}).toArray(),
    loadValuationFxRates(db),
    loadNppBehaviorConfig(db, turn),
    loadNppCorporationBondLookups(db, preloaded),
    loadGroupDirectionMembership(db, nppCorps, preloaded?.groupMembership),
    withNppAutonomySnapshot(db, async () => {
      const engineSix = new Map<string, boolean>();
      const engineSeven = new Map<string, boolean>();
      const [levelsSix, levelsSeven] = await Promise.all([
        Promise.all(
          cohortCountryIds.map((countryId) => nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL))
        ),
        Promise.all(
          cohortCountryIds.map((countryId) => nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL))
        ),
      ]);
      cohortCountryIds.forEach((countryId, index) => {
        engineSix.set(countryId, levelsSix[index] === true);
        engineSeven.set(countryId, levelsSeven[index] === true);
      });
      return { engineSix, engineSeven };
    }),
  ]);

  if (plantsEnabled && plantsBundle) {
    const [bankSnapshot, colByState, nppGameConfig, eraUnitScale, groupResolver] = plantsBundle;
    const plantsYear =
      strategyGate?.currentYear ??
      (strategyGate?.startingYear ?? STARTING_YEAR) +
        Math.floor(((strategyGate?.currentTurn ?? turn) - 1) / TURNS_PER_YEAR);

    // Bank rates are fixed during this phase; reuse this snapshot for quotes.
    bankRates = bankSnapshot.bankRates;
    const primeByCountry = bankSnapshot.primeByCountry;
    conversionPaceShare = nppGameConfig?.producerConversionPaceShare ?? 0;
    fundedRestartStage = nppGameConfig?.producerFundedRestartStage ?? 0;
    shortageGrowthFinanceConfig = resolveShortageGrowthFinanceConfig(nppGameConfig);
    productFillStage = nppGameConfig?.nppGrowthPerProductFillStage ?? 0;
    captiveDeliveryStage = nppGameConfig?.producerCaptiveDeliveryStage ?? 0;
    const nationalShareOf = buildNppNationalShareResolver(globalSectors);
    const materialCapexEnabled = (nppGameConfig?.materialCapexStage ?? 0) >= 1;
    const capexLiveBomShare = resolveLiveCapexBomShare(nppGameConfig, turn);
    const allPriceDocs = [...priceByCommodity.values()];
    const livePriceMapByCountry = new Map<string, ReturnType<typeof resolveCapexLivePriceMap>>();
    const livePricesOf = (countryId: string) => {
      let map = livePriceMapByCountry.get(countryId);
      if (!map) {
        map = resolveCapexLivePriceMap(allPriceDocs, countryId, eraUnitScale);
        livePriceMapByCountry.set(countryId, map);
      }
      return map;
    };
    const liveBomPriceIndexOf = (sectorType: CorporationType, countryId: string) =>
      sectorBomLivePriceIndex(sectorType, livePricesOf(countryId), eraUnitScale);
    plants = {
      enabled: true,
      year: plantsYear,
      eraUnitScale,
      buildPriceScale: resolvePlantBuildPriceScale(nppGameConfig?.plantBuildPriceScale),
      capexLiveBomShare,
      liveBomPriceIndexOf,
      ...(materialCapexEnabled ? { materialCapexEnabled: true, livePricesOf } : {}),
      preset: resolvePresetIdFromGameState(strategyGate),
      primeRateOf: (cid) => primeByCountry.get(cid) ?? 0,
      costOfLivingOf: (sid) => colByState.get(sid) ?? null,
      commodityDemandOf: (commodity) => priceByCommodity.get(commodity)?.globalDemand ?? null,
      commodityStateDemandOf: (commodity, stateId) =>
        priceByCommodity.get(commodity)?.stateDemand?.[stateId] ?? null,
      commodityCountryDemandOf: countryDemandResolver(priceByCommodity, states),
      commandEconomyEnabled: nppGameConfig?.commandEconomyEnabled === true,
      nationalShareOf,
      ...(wholePlantsOn(nppGameConfig?.wholePlantsStage) ? { wholePlants: true } : {}),
      ...((nppGameConfig?.producerCaptiveDeliveryStage ?? 0) >= 3
        ? { captiveMarketValue: true }
        : {}),
      ...((nppGameConfig?.nppDividendAfterTaxStage ?? 0) >= 2
        ? { holdExpansionAtCashFloor: true }
        : {}),
    };
    if (groupResolver) plants.groupDominanceSectorsOf = groupResolver;
  }
  // Capacity-decision observations, aggregated in memory and flushed once for
  // the whole cohort below: no per-row turn queries, no new reads.
  const capacityObservations: CapacityDecisionObservation[] = [];
  const capexRows: BuildCapexTxInput[] = [];
  const entryDiagnostics: NppMarketEntryDiagnostic[] = [];

  // Resolve the world's current decade once for NPP tech-tree auto-picks.
  let techCurrentYear = 0;
  let techLegacy: LegacyTechContext | undefined;
  let sectorResearchByLane: ReadonlyMap<string, number> | undefined;
  let techDiffusion: TechDiffusionSnapshot | undefined;
  if (techTreesEnabled && techBundle) {
    const [researchByLane, diffusion, legacy] = techBundle;
    sectorResearchByLane = researchByLane;
    techDiffusion = diffusion;
    const startingYear = strategyGate?.startingYear ?? STARTING_YEAR;
    techCurrentYear =
      strategyGate?.currentYear ??
      startingYear + Math.floor(((strategyGate?.currentTurn ?? turn) - 1) / TURNS_PER_YEAR);
    techLegacy = legacy;
  }

  const manufacturingProductProjects = buildNppProductProjectsV2({
    state: manufacturingProductProjectState,
    nppCorporations: nppCorps,
    sectorsByCorp,
    turn,
    techCurrentYear,
    techTreesEnabled,
    plants,
    priceRatioOf,
  });

  // Local-per-anchor rates for every live currency, loaded once.
  const fxByCurrency = new Map<string, number>();
  for (const rate of exchangeRateDocs) {
    if (rate.currencyCode && typeof rate.rate === "number" && rate.rate > 0) {
      fxByCurrency.set(rate.currencyCode, rate.rate);
    }
  }
  const { retailExpansionPaused, ledgerShadow, bankingPolicy } = behaviorConfig;
  const nppConstructionFinanceEnabled =
    plants?.enabled === true &&
    bankingPolicy.privateBanking &&
    bankingPolicy.treasuryCashLedger &&
    bankingPolicy.constructionFinance;
  const constructionFundingPool = nppConstructionFinanceEnabled
    ? await loadNppConstructionFundingPool({
        db,
        turn,
        corporations: nppCorps,
        policy: bankingPolicy,
        eraUnitScale: plants?.eraUnitScale ?? 1,
        fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
      })
    : null;
  const constructionFinanceCandidates: NppConstructionFinanceCandidate[] = [];

  const { issuerBondsByCorpId, heldBondsByCorpId } = bondLookups;

  // Funded market: AI entrants build the recipe whose outputs are short. The
  // era gate needs the in-game year whether or not tech trees are on.
  const fundedRecipeWorld: FoundingRecipeWorld | undefined =
    transitionFirstFundedTurn != null
      ? {
          currentYear:
            strategyGate?.currentYear ??
            (strategyGate?.startingYear ?? STARTING_YEAR) +
              Math.floor(((strategyGate?.currentTurn ?? turn) - 1) / TURNS_PER_YEAR),
          techTreesEnabled,
          sectorResearchByLane,
          techDiffusion,
        }
      : undefined;
  // Founding never lands a plant its state cannot supply: the recipe it would
  // build is read against last turn's delivered input fill there. One value
  // per state and lane for the whole cohort; nothing in the pass moves it.
  const foundingInputByCell = new Map<string, number | null>();
  placementSignals.foundingInputAvailabilityOf = (candidate) => {
    const lane = candidate.sectorType;
    const key = `${candidate.stateId}|${lane}`;
    const cached = foundingInputByCell.get(key);
    if (cached !== undefined) return cached;
    const value = foundingInputAvailability(
      lane,
      candidate.countryId,
      (commodity, countryId) =>
        statePriceRatioOf(commodity, candidate.stateId) ?? priceRatioOf(commodity, countryId),
      fundedRecipeWorld,
      { stateId: candidate.stateId, availabilityOf: stateInputAvailabilityOf }
    );
    foundingInputByCell.set(key, value);
    return value;
  };
  // Shortage per recipe (AI restarts) and per book (short-lane growth finance)
  // from the latest funded settlement, in one projected read.
  const shortageGrowthFinanceOn = shortageGrowthFinanceConfig != null && fundedWorldEpoch != null;
  let latestFundedOutcome;
  if ((fundedRestartStage >= 1 || shortageGrowthFinanceOn) && fundedWorldEpoch) {
    const outcomes = producerMarketOutcomesCollection<{
      _id: string;
      worldEpoch: string;
      turn: number;
      recipePressure?: Record<string, number>;
      bookPressure?: Record<string, number>;
    }>(db);
    const projection = {
      ...(fundedRestartStage >= 1 ? { recipePressure: 1 } : {}),
      ...(shortageGrowthFinanceOn ? { bookPressure: 1 } : {}),
    };
    latestFundedOutcome =
      (await outcomes.findOne(
        { _id: `${fundedWorldEpoch}:${turn}`, worldEpoch: fundedWorldEpoch, turn },
        { projection }
      )) ??
      (await outcomes.findOne(
        { worldEpoch: fundedWorldEpoch, turn: { $lte: turn } },
        { sort: { turn: -1 }, projection }
      ));
  }
  const recipePressureByKey =
    fundedRestartStage >= 1 && latestFundedOutcome
      ? new Map(Object.entries(latestFundedOutcome.recipePressure ?? {}))
      : null;
  const bookPressureByBook =
    shortageGrowthFinanceOn && latestFundedOutcome
      ? new Map(Object.entries(latestFundedOutcome.bookPressure ?? {}))
      : null;
  const shortageGrowthFinance: NppCorpDecisionContext["shortageGrowthFinance"] =
    shortageGrowthFinanceConfig && bookPressureByBook && bookPressureByBook.size > 0
      ? {
          config: shortageGrowthFinanceConfig,
          pressureOf: (sector) =>
            sectorBookPressure(
              sector.producerSettlement as Parameters<typeof sectorBookPressure>[0],
              fundedWorldEpoch,
              bookPressureByBook,
              productFillStage >= 1
            ),
        }
      : undefined;
  const strategyLoopEnabled = strategyGate?.nppCorpStrategyEnabled !== false;
  // Frontier-entry experiment turn state (issue #991). See
  // createFrontierEntryTurnState: fail-closed, no new turn-path round trip.
  const frontierEntryTurn = createFrontierEntryTurnState(
    strategyGate?.frontierEntryExperimentEnabled
  );

  // Pace AI free conversions: a per-country allowance of capacity book value per turn.
  const capacityBookByCountry = new Map<string, number>();
  if (conversionPaceShare > 0)
    for (const s of globalSectors)
      if (s.mothballed !== true && s.countryId)
        capacityBookByCountry.set(
          String(s.countryId),
          (capacityBookByCountry.get(String(s.countryId)) ?? 0) + (s.capacityBookAnchor ?? 0)
        );
  const conversionBudgets = buildConversionBudgets(capacityBookByCountry, conversionPaceShare);

  const autopilotAlerts: Array<{ corp: Corporation; kinds: CorpAutopilotAdvisory[] }> = [];

  // v2: one cohort bundle for the relocation-bond credit fan. Absent on v1,
  // where `resolveNppMarketEntryCredit` reads per corporation.
  const relocationCreditBatch = preloaded?.batchRelocationCredit
    ? createRelocationCreditBatch({
        db,
        corporations: nppCorps,
        sectorsByCorp,
        heldBondsByCorpId,
        fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
        bankRates,
        writeReason: setNppMarketEntryReason,
      })
    : null;

  const orderedCorps =
    conversionPaceShare > 0
      ? [...nppCorps].sort((a, b) => (a._id.toString() < b._id.toString() ? -1 : 1))
      : nppCorps;
  for (const corp of orderedCorps) {
    try {
      const sectors = sectorsByCorp.get(corp._id.toString()) ?? [];
      const autopilot = isAutopilotRun(corp);
      const operator = operatorPermissionsFor(corp);
      const borrowAllowed = operatorMay(operator, "borrow");
      const archetype =
        (corp.ceoId && archetypeByNppId.get(corp.ceoId.toString())) || DEFAULT_ARCHETYPE;
      const corpCurrency = resolveCorpLiquidCurrencyCode(corp);
      const corpFxRate = (corpCurrency && fxByCurrency.get(corpCurrency)) || 1;
      const entryCohortEligible = glutStaggerEligible(corp._id.toString(), turn);
      const criticalLogisticsEligible = criticalLogisticsStaggerEligible(corp._id.toString(), turn);
      const foreignMarkets = foreignMarketsByCorp.get(corp._id.toString());
      const lane = corporationLane(corp);
      const nppTrack = corp.ceoId ? trackRecordByNppId.get(corp.ceoId.toString()) : undefined;
      const effectiveCeoLevel = corp.ceoPay?.level ?? ceoLevel(lane ? nppTrack?.[lane] : undefined);
      const decisionContext: NppCorpDecisionContext = {
        corp,
        ceoLevel: effectiveCeoLevel,
        ceoAlignment: corp.ceoPay?.alignment,
        compensationTier: corp.operatorPolicy?.compensationTier,
        cohortStepTurns: parity?.modulus ?? 1,
        foreignOperationAllowed:
          corp.acquisitionSettlementId || foreignMarkets
            ? (stateId, sectorType) => {
                const country = countryOfState.get(stateId);
                return (
                  !corp.acquisitionSettlementId &&
                  !!country &&
                  !foreignMarkets?.has(JSON.stringify([country, sectorType]))
                );
              }
            : undefined,
        groupDirection: groupMembership?.eligibleManagementRoots?.has(
          groupMembership.rootByCorpId.get(corp._id.toString()) ?? ""
        )
          ? corp.groupDirection
          : undefined,
        groupRootId: groupMembership?.rootByCorpId.get(corp._id.toString()),
        sectors,
        turn,
        now,
        fxRate: corpFxRate,
        competitorCountOf: makeCapacityCompetitorCounter(competitorsByBucket),
        challengerBoostOf: (sectorType, ownCorporationId) =>
          challengerBoost(concentrationBySector.get(sectorType), ownCorporationId),
        fxByCurrency,
        strategy: corp.nppStrategy,
        strategyEligible: entryCohortEligible,
        ordinaryEntryEligible: entryCohortEligible,
        criticalLogisticsEntryEligible: criticalLogisticsEligible,
        criticalLogisticsShortageEligible: criticalLogisticsEligible && borrowAllowed,
        operator,
        // An operator barred from borrowing (autopilot by default) never takes shortage-entry credit.
        shortageEntryEligible: entryCohortEligible && borrowAllowed,
        retailExpansionPaused,
        caretakerMandate: corp.caretakerCeo?.mandate ?? "active",
        settledBudgetBasis: (
          preloaded?.settledBudgetBasisByCorpId ?? subhour?.settledBudgetBasisByCorpId
        )?.get(corp._id.toString()),
        strategyLoopEnabled,
        debtServiceAnchor: netPerTurnDebtServiceAnchor({
          issuerBonds: issuerBondsByCorpId.get(corp._id.toString()),
          heldPositions: heldBondsByCorpId.get(corp._id.toString()),
          fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
          // The government bond subsidy waives issuer interest for national
          // enterprises, exactly as `perTurnBondDragOnNetIncome` does.
          isNationalEnterprise: !!corp.countryOwnerId,
        }),
        modifiers: autopilot ? AUTOPILOT_MODIFIERS : ceoArchetypeModifiers(archetype),
        currentYear: techCurrentYear > 0 ? techCurrentYear : undefined,
        techTreesEnabled,
        sectorResearchByLane,
        techDiffusion,
        frontierEntry: autopilot ? undefined : frontierEntryTurn,
        engineSix: engineSixByCountry.engineSix.get(corp.countryId) === true,
        engineSeven: engineSixByCountry.engineSeven.get(corp.countryId) === true,
        transitionFirstFundedTurn,
        fundedRecipeWorld,
        fundedWorldEpoch,
        conversionBudgetOf:
          conversionPaceShare > 0 ? (countryId) => conversionBudgets.get(countryId) : undefined,
        localShareOf,
        fundedRestartPressureOf: recipePressureByKey
          ? (sectorType, strategyId) => recipePressureByKey.get(recipeKey(sectorType, strategyId))
          : undefined,
        ...(shortageGrowthFinance && !autopilot ? { shortageGrowthFinance } : {}),
        ...(productFillStage >= 1 ? { productFillStage } : {}),
        ...(captiveDeliveryStage >= 1 ? { captiveDeliveryStage } : {}),
      };
      let decision = makeNppCorpDecision(
        decisionContext,
        candidatesByCountry,
        stateControlled,
        priceRatioOf,
        plants,
        placementSignals
      );

      // An ask policy runs the same decision as a dry suggestion, never a cash write.
      // Each proposal is pinned to the current CEO and inserted only while absent.
      if (
        autopilot &&
        corp.autopilot &&
        corp.ceoId &&
        corp.userId &&
        ((operator.actions.found === "ask" && !corp.autopilot.proposals?.found) ||
          (operator.actions.dividends === "ask" && !corp.autopilot.proposals?.dividends))
      ) {
        const shadow = makeNppCorpDecision(
          {
            ...decisionContext,
            previewAutopilotFounding: operator.actions.found === "ask",
            operator: {
              ...operator,
              actions: {
                ...operator.actions,
                found: operator.actions.found === "ask" ? "allow" : operator.actions.found,
                dividends:
                  operator.actions.dividends === "ask" ? "allow" : operator.actions.dividends,
              },
            },
          },
          candidatesByCountry,
          stateControlled,
          priceRatioOf,
          plants,
          placementSignals
        );
        corpUpdates.push(...buildAutopilotProposalOps(corp, operator, shadow, turn));
      }

      decision = relocationCreditBatch
        ? await relocationCreditBatch.resolve({
            corporation: corp,
            decision,
            turn,
            fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
            corpFxRate,
            retry: (creditLocal) =>
              makeNppCorpDecision(
                { ...decisionContext, shortageEntryCreditLocal: creditLocal },
                candidatesByCountry,
                stateControlled,
                priceRatioOf,
                plants,
                placementSignals
              ),
          })
        : await resolveNppMarketEntryCredit({
            db,
            corporation: corp,
            decision,
            turn,
            fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
            bankRates,
            corpFxRate,
            retry: (creditLocal) =>
              makeNppCorpDecision(
                { ...decisionContext, shortageEntryCreditLocal: creditLocal },
                candidatesByCountry,
                stateControlled,
                priceRatioOf,
                plants,
                placementSignals
              ),
          });
      // Charge the pacing allowance once, for the decision that is applied.
      if (decision.conversionCharge)
        chargeConversionBudget(
          conversionBudgets.get(decision.conversionCharge.countryId),
          decision.conversionCharge.cost
        );
      if (nppConstructionFinanceEnabled && corpCurrency && borrowAllowed) {
        // A short-lane growth request may put in cash below the floor, read from
        // the cash left after this decision's own builds (rules/shortageGrowthFinance).
        const cashAfterDecisionLocal = (corp.liquidCapital ?? 0) + decision.liquidCapitalDelta;
        for (const intent of decision.constructionFinanceIntents ?? []) {
          constructionFinanceCandidates.push({
            ...intent,
            ...(intent.shortageGrowth
              ? {
                  cashContributionLimitLocal: shortageGrowthCashContributionLimit(
                    cashAfterDecisionLocal,
                    decision.cashFloorLocal ?? 0,
                    plants?.holdExpansionAtCashFloor === true
                  ),
                }
              : {}),
            corporation: corp,
            currency: corpCurrency,
            buildContext: {
              destinationCurrency: currencyForCountry(intent.sector.countryId ?? corp.countryId),
              eraUnitScale: plants?.eraUnitScale ?? 1,
              growthUnits: intent.growthUnits,
            },
          });
        }
      }
      markMarketsActive(placementSignals, decision.newSectors);
      if (decision.entryDiagnostic) entryDiagnostics.push(decision.entryDiagnostic);
      // Cohort telemetry aggregate (credit-rewrite included); see capacityDecisionTelemetry.
      mergeCapacityObservations(
        capacityObservations,
        decision.capacityObservations,
        decision.entryDiagnostic?.reason
      );
      if (decision.operatorObservation) operatorObservations.push(decision.operatorObservation);
      const {
        founded,
        update: corpUpdateOp,
        witness,
      } = buildNppDecisionCashWrites({
        decision,
        corporation: corp,
        capexRows,
        claimDemandUnits: placementSignals.claimDemandUnits,
        currencyCode: corpCurrency,
        rate: corpFxRate,
        shadowEnabled: ledgerShadow,
        blocked,
        turn,
        now,
      });
      if (corpUpdateOp) {
        corpUpdates.push(corpUpdateOp);
        decisionCashOps.push(corpUpdateOp);
      }
      if (witness) foundingCashWitnesses.push(witness);

      // Budget tech from post-decision cash and preserve the same safety floor.
      // Autopilot computes the same pick into scratch arrays and leaves it to the
      // owner: a tech lane commitment is permanent, so it is the owner's call.
      const techScratch: TechUnlockLedgerInput[] = [];
      const researchPermission = operator.actions.research;
      if (
        techTreesEnabled &&
        decisionContext.caretakerMandate !== "passive" &&
        researchPermission !== "never"
      ) {
        maybePushNppTechUnlock({
          corp,
          dailyGrossRevenueLocal: corpDailyGrossRevenueLocalFromSectors(sectors, corp, {
            plantsEnabled,
            eraUnitScale: plants?.eraUnitScale ?? 1,
            fxByCurrency: valuationFx,
          }),
          techCashFloorLocal: corpTechCashFloorLocal(corp, {
            eraUnitScale: plants?.eraUnitScale ?? 1,
            fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
          }),
          techPlantBasis: corpTechPlantBasisFromSectors(sectors, corp, {
            fxByCurrency: valuationFx,
          }),
          techLegacy,
          techCurrentYear,
          turn,
          now,
          corpUpdates: researchPermission === "allow" ? corpUpdates : [],
          liquidCapitalDelta: decision.liquidCapitalDelta,
          cashReserve: decision.cashFloorLocal,
          techLedger: researchPermission === "allow" ? techLedger : techScratch,
          v7Bottleneck:
            decisionContext.engineSeven === true
              ? {
                  inputPressure: sectors.reduce((max, s) => {
                    const prod = s.producedUnits ?? 0;
                    const sold = s.soldUnits ?? 0;
                    return prod > 0 && sold / prod < 0.7 ? Math.max(max, 1.25) : max;
                  }, 1.0),
                  soldShare:
                    sectors.length > 0
                      ? sectors.reduce((sum, s) => {
                          const prod = s.producedUnits ?? 0;
                          const sold = s.soldUnits ?? 0;
                          return sum + (prod > 0 ? Math.min(1, sold / prod) : 0.8);
                        }, 0) / sectors.length
                      : 0.8,
                  qualityLagging: (corp.rdScore ?? 0) < 25,
                }
              : undefined,
        });
      }

      if (autopilot && corp.autopilot) {
        const advisories = deriveAutopilotAdvisories(
          {
            chronicLowFill: decision.autopilotSignals?.chronicLowFill === true,
            debtDominant: decision.autopilotSignals?.debtDominant === true,
            losingSectors: decision.autopilotSignals?.losingSectors ?? 0,
            distressed: distressAdvisoryActive({
              flagged: corp.financialDistressSinceTurn != null,
              liquidCapital: corp.liquidCapital,
              hasDefaultedBond: (issuerBondsByCorpId.get(corp._id.toString()) ?? []).some(
                (b) => b.defaulted === true && b.matured !== true
              ),
              hasStalledProducerBill: (corp.producerPayables?.claims ?? []).some(
                (c) => c.amount > 0 && c.notShrinkingSince != null
              ),
            }),
            affordableTech: techScratch[0]?.nodeName ?? null,
          },
          corp.autopilot.advisories,
          turn
        );
        const budgetSet: Record<string, unknown> = {};
        for (const [lever, change] of Object.entries(decision.autopilotBudgetChanges ?? {})) {
          budgetSet[`autopilot.budgetChanges.${lever}`] = change;
        }
        if (Object.keys(budgetSet).length > 0) {
          corpUpdates.push({
            filter: { _id: corp._id },
            update: { $set: { ...budgetSet, updatedAt: now } },
          });
        }
        if (advisoriesChanged(corp.autopilot.advisories, advisories)) {
          const notify = advisoriesToNotify(
            corp.autopilot.advisories,
            advisories,
            corp.autopilot.notifiedTurn,
            turn
          );
          const $set: Record<string, unknown> = {
            "autopilot.advisories": advisories,
            updatedAt: now,
          };
          for (const a of notify) $set[`autopilot.notifiedTurn.${a.kind}`] = turn;
          corpUpdates.push({ filter: { _id: corp._id }, update: { $set } });
          if (notify.length > 0) autopilotAlerts.push({ corp, kinds: notify });
        }
      }

      // Accrual (the score memory) happens every turn inside the decision, but the
      // stored document only needs rewriting when its meaningful content changed.
      if (decision.strategy && strategyStateNeedsPersist(corp.nppStrategy, decision.strategy)) {
        corpUpdates.push({
          filter: { _id: corp._id },
          update: { $set: { nppStrategy: decision.strategy, updatedAt: now } },
        });
      }

      allSectorUpdates.push(...decision.sectorUpdates);

      newSectors.push(...founded);

      if (decision.divestedSectorIds) {
        allDivestedSectorIds.push(...decision.divestedSectorIds);
      }
    } catch (error) {
      // A company whose sites need a currency with no quote this turn is skipped,
      // so one missing exchange rate cannot stop the whole turn.
      if (!(error instanceof Error) || !error.message.startsWith("Exchange rate unavailable"))
        throw error;
      logger.warn(
        "NPP Corporation Behavior",
        `${String(corp._id)} skipped this turn: ${error.message}`
      );
    }
  }

  // v2: every planned relocation bond lands in loop order, exactly where v1's
  // per-corp `insertOne` would have put it, before the caller reads bonds again.
  const relocationBonds = relocationCreditBatch?.plannedBonds();

  // Short-lane growth requests rank under their own cap with exposure and cash
  // limits (rules/shortageGrowthFinance); every other request keeps the
  // ordinary cap. With the stage off no candidate carries shortageGrowth.
  const shortageCandidates = constructionFinanceCandidates.filter((c) => c.shortageGrowth);
  const ordinaryCandidates =
    shortageCandidates.length > 0
      ? constructionFinanceCandidates.filter((c) => !c.shortageGrowth)
      : constructionFinanceCandidates;
  const boundedConstructionFinance = nppConstructionFinanceEnabled
    ? boundNppConstructionFinanceCandidates(ordinaryCandidates)
    : { selected: [] as NppConstructionFinanceCandidate[], backlogCount: 0 };
  if (nppConstructionFinanceEnabled && shortageCandidates.length > 0) {
    const bounded = boundNppShortageGrowthFinanceCandidates(
      shortageCandidates,
      shortageGrowthFinanceConfig,
      constructionFundingPool
    );
    boundedConstructionFinance.selected.push(...bounded.selected);
    boundedConstructionFinance.backlogCount += bounded.backlogCount;
  }
  const constructionFinanceRequests: NppConstructionFinanceRequest[] = [];
  let constructionFinanceBacklogCount =
    boundedConstructionFinance.backlogCount +
    (nppConstructionFinanceEnabled && !constructionFundingPool
      ? boundedConstructionFinance.selected.length
      : 0);
  if (constructionFundingPool) {
    const workingCapacity = createNppConstructionWorkingCapacity();
    for (const candidate of boundedConstructionFinance.selected) {
      const selected = selectNppConstructionFundingContext(
        constructionFundingPool,
        candidate,
        workingCapacity
      );
      if (!selected) {
        constructionFinanceBacklogCount += 1;
        continue;
      }
      constructionFinanceRequests.push({
        ...candidate,
        bankId: selected.bankId,
        principal: selected.principal,
        termTurns: NPP_CONSTRUCTION_FINANCE_TERM_TURNS,
        preloadedFundingContext: {
          ...selected.context,
          cashWitnessContext: { ledgerShadowEnabled: ledgerShadow, rates: fxByCurrency },
        },
      });
    }
  }

  const reinvestmentCashWitnesses = await flushNppCapacityWriteback(db, {
    turn,
    now,
    entryDiagnostics,
    capexRows,
    cashOperations: decisionCashOps,
    shadowEnabled: ledgerShadow,
    capacityObservations,
    operatorObservations,
  });

  await createNotifications(
    autopilotAlerts.flatMap(({ corp, kinds }) =>
      corp.userId
        ? kinds.map((kind) => {
            const copy = AUTOPILOT_ADVISORY_COPY[kind.kind];
            return {
              userId: corp.userId!,
              type: "corp_autopilot_advisory" as const,
              title: `${corp.name}: ${copy.title}`,
              message: copy.body(kind.subject),
              metadata: { corporationId: corp._id.toString(), advisory: kind.kind },
            };
          })
        : []
    )
  );

  return {
    ...(relocationBonds?.length ? { relocationBonds } : {}),
    corpUpdates,
    sectorUpdates: allSectorUpdates,
    newSectors,
    divestedSectorIds: allDivestedSectorIds,
    techLedger,
    manufacturingProductProjects,
    constructionFinanceRequests,
    constructionFinanceCandidateCount: constructionFinanceCandidates.length,
    constructionFinanceBacklogCount,
    ...(foundingCashWitnesses.length ? { foundingCashWitnesses } : {}),
    ...(reinvestmentCashWitnesses.length ? { reinvestmentCashWitnesses } : {}),
  };
}

/** Country demand per commodity: the sum of its states' demand, memoised per lookup. */
function countryDemandResolver(
  priceByCommodity: ReadonlyMap<string, { stateDemand?: Record<string, number> | null }>,
  states: readonly Pick<State, "_id" | "countryId">[]
): (commodity: string, countryId: string) => number | null {
  const statesByCountry = new Map<string, string[]>();
  for (const s of states) {
    const list = statesByCountry.get(String(s.countryId)) ?? [];
    list.push(String(s._id));
    statesByCountry.set(String(s.countryId), list);
  }
  const memo = new Map<string, number | null>();
  return (commodity, countryId) => {
    const key = `${commodity}|${countryId}`;
    if (memo.has(key)) return memo.get(key)!;
    const byState = priceByCommodity.get(commodity)?.stateDemand;
    const ids = statesByCountry.get(countryId) ?? [];
    const value =
      byState && ids.length ? ids.reduce((n, id) => n + (Number(byState[id]) || 0), 0) : null;
    memo.set(key, value);
    return value;
  };
}
