import { settleMonopolyChargeReceipts } from "./monopolyChargeReceipts";
import { sectorIdHex } from "./sectorTurnSharedCache";
import { readTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/** Post-market side effects of the corporation turn: shadow phase, media, ventures, contracts, FX spreads and strike pulses. */
import { workerConfig } from "@/lib/config/worker";
import { runFundedProducerTurn } from "./fundedProducerTurn";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { CorporateSector, GameState, State, TxThresholds } from "@/lib/db/types";
import { type AnyBulkWriteOperation, ObjectId } from "mongodb";
import type { LabourContext } from "@/lib/labour/laborCost";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { PoliticalMediaOrderForClearing } from "@/lib/politicalMedia/journal";
import { type CommodityType, eraScaledBasePrices } from "@/lib/constants/commodities";
import { deferAfterTurn, drainDeferredTurnWorkThrough } from "@/lib/turn/deferredTurnWork";
import { runProducerMarketShadowPhase, shadowFitsPhaseBudget } from "./producerMarketShadowPhase";
import { PHASE_TIMEOUT_MS } from "@/lib/turn/processingLock";
import { processNppCorporationDecisions } from "@/lib/turn/nppCorporationBehavior";
import { corporationsWithReservedTaxCash } from "./corporateDecisionCash";
import { persistNppManufacturingProjects } from "./persistManufacturingProjects";
import { groupForecastWriteOps } from "./groupSupplyTurn";
import { deleteDivestedNppSectors } from "../npp/divestmentPersistence";
import { persistLabourIndices, persistLabourDemand } from "./corporationTurnPhases";
import { partitionedBulkWrite } from "./partitionedBulkWrite";
import {
  applyJournaledOps,
  runJournaledStep,
  runJournaledStepWithOutput,
  readJournal,
  CorporationTurnStepRefusedError,
  type JournalContext,
} from "./resume/journal";
import { resilienceStageOf } from "./resume/rules";
import { applyOperatingCashThenDevelopmentCash } from "./manufacturingDevelopmentCashSettlement";
import { applyCorporationCashWrites } from "@/lib/turn/npp/foundingCashLedger";
import { startNppVentures } from "@/lib/products/venture/nppStart";
import { ventureDomainsEnabled } from "@/lib/products/venture/access";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import { processProductVentures } from "@/lib/products/venture/turn";
import { attemptNppConstructionFinance } from "./nppConstructionFinanceAttempts";
import {
  flushNppTechUnlockLedger,
  buildTechUnlockFlushAudit,
} from "@/lib/corporations/techTree/techUnlockLedger";
import { creditEquityPoolsBatch } from "@/lib/equities/marketPool";
import type { CoverageSectorInput } from "@/lib/advertising/rules/coverage";
import { processAdvertisingTurn } from "@/lib/advertising/settlementTurn";
import { settlePoliticalMediaOrdersTurn } from "./politicalMediaSettlement";
import {
  type PaidPoliticalMediaSellerAmount,
  attributeMediaProductSales,
  reconcileMediaProductDelivery,
} from "@/lib/products/rules/mediaProductSales";
import {
  type SettledPoliticalAttentionOrder,
  addSettledPoliticalAttention,
} from "@/lib/mediaOperatingModels/reach";
import { persistMediaProductSales } from "@/lib/products/mediaProductSales";
import { applyMediaEditorialEffects } from "@/lib/mediaEditorial/applyEffects";
import { processNppSupplyAgreements } from "@/lib/turn/npp/nppSupplyAgreements";
import { nppPhaseCompletedSubhour } from "@/lib/turn/subhour/nppSubhourTick";
import { processNppProspecting } from "@/lib/turn/npp/nppProspecting";
import { processNppCorpTreasury } from "@/lib/turn/npp/nppCorpTreasury";
import { processNppCapitalActions } from "@/lib/turn/npp/nppCapitalActionsPass";
import { distributeConversionSpreadsBatch } from "@/lib/currency/marketMaker";
import {
  fireStrikeStartedPulse,
  fireStrikeResolvedPulse,
} from "@/lib/corporations/sentimentEvents";
import type { Db, WithId } from "mongodb";
import type {
  CorpSnapshot,
  CorporationLookups,
  SectorUpdateOp,
} from "@/lib/turn/corporation/types";
import type { SectorTurnEnv } from "@/lib/turn/corporation/sectorTurn";
import type { GroupMembership } from "@/lib/corporations/groups/groupMembership";
import type { Corporation } from "@/lib/db/types";
import type { MarketContext } from "@/lib/market/marketContext";
import type { CorpLoyaltyUpdate } from "@/lib/turn/corporation/brandLoyaltyTurn";
import type { VentureDomain } from "@/lib/products/venture/types";
import type { PoliticalMediaSettlementPlan } from "@/lib/politicalMedia/journal";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { isSingleplayer } from "@/lib/singleplayer";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Document } from "mongodb";
import { commodityQualityCollection } from "@/lib/db/repositories/commodityQuality";
import { insertNppNewSectors } from "./corporationTurnPayouts";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { loadProducerPath } from "@/lib/market/producerMarket/liveMode";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { logger } from "@/lib/observability/logger";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { snapshotTreasuryCurrency } from "@/lib/ledger/balanceSnapshot";
import type { TreasuryCashContext } from "@/lib/nationalization/treasuryLedger";

const nppSubhourJournalTurn = (targetTurn: number) => targetTurn + 0.5;

type NppBudgetBasisRow = readonly [
  corporationId: string,
  revenue: number,
  incomePreDividends: number,
];

/** Keep the compact NPP decision inputs beside the settled producer receipt for the next sub-hour tick. */
async function persistNppDecisionBudgetBasis(
  db: Db,
  worldEpoch: string,
  turn: number,
  corpSnapshots: readonly Pick<CorpSnapshot, "corpId" | "revenue" | "incomePreDividends">[]
): Promise<void> {
  if (corpSnapshots.length === 0) return;
  const rows: NppBudgetBasisRow[] = corpSnapshots.map(({ corpId, revenue, incomePreDividends }) => [
    corpId.toHexString(),
    revenue,
    incomePreDividends,
  ]);
  const key = JSON.stringify([worldEpoch, turn]);
  const result = await producerEconomyTurnsCollection<{ _id: string; status: string }>(
    db
  ).updateOne({ _id: key, status: "settled" }, { $set: { nppBudgetBasis: rows } });
  if (result.matchedCount !== 1)
    logger.warn(
      "corporationTurn",
      "NPP decision budget basis was not stored on the settled producer receipt",
      { turn, key }
    );
}

export async function nppDecisionsHandledSubhour(
  db: Db,
  journal: JournalContext,
  turn: number | undefined,
  gameState: GameState | null,
  config: WithId<GameConfig> | null
): Promise<boolean> {
  const completedCandidate =
    typeof turn === "number" &&
    gameState !== null &&
    nppPhaseCompletedSubhour({ gameState, config, newTurn: turn }, "nppCorpDecisions");
  if (
    completedCandidate &&
    (await gameConfigCollection(db).findOne({ _id: "default" }, { projection: { simSandbox: 1 } }))
      ?.simSandbox !== true
  )
    return true;
  if (typeof turn !== "number" || !gameState) return false;
  const subhourState = gameState as GameState & {
    subhourNppTurns?: { attempted?: { postTurn?: number } };
  };
  if (subhourState.subhourNppTurns?.attempted?.postTurn !== turn) return false;
  const subhourJournal = await readJournal({
    ...journal,
    stage: 2,
    turn: nppSubhourJournalTurn(turn),
  });
  if (!subhourJournal) return false;
  const phases = subhourJournal.phases ?? {};
  const complete = [
    "nppCorporationDecisions",
    "nppManufacturingProjects",
    "nppDivestment",
    "nppSectorUpdates",
    "nppCorporationCash",
    "nppConstructionFinance",
    "nppTechLedger",
    "nppNewSectors",
  ].every((phase) => phases[phase] === "done");
  if (!complete) {
    const downstreamTouched = [
      "nppManufacturingProjects",
      "nppDivestment",
      "nppSectorUpdates",
      "nppCorporationCash",
      "nppConstructionFinance",
      "nppTechLedger",
      "nppNewSectors",
    ].some((phase) => phases[phase] === "started" || phases[phase] === "done");
    if (downstreamTouched) {
      throw new CorporationTurnStepRefusedError("nppCorpDecisions sub-hour incomplete");
    }
    logger.warn(
      "corporationTurn",
      "nppCorpDecisions sub-hour interrupted before write phases; falling back to hourly pass",
      { turn }
    );
    return false;
  }
  await gameStateCollection(db).updateOne(
    { _id: "current", currentTurn: turn - 1 },
    { $set: { "subhourNppTurns.completed.nppCorpDecisions": turn } }
  );
  return true;
}

/** Run next turn's NPP decisions after the previous turn's accounts have committed. */
export async function runNppCorporationDecisionsSubhour(
  db: Db,
  targetTurn: number,
  now: Date,
  worldEpoch: string | null | undefined
): Promise<{ completed: boolean; corporations: number; sectors: number }> {
  if (targetTurn <= 2) return { completed: false, corporations: 0, sectors: 0 };
  const [config, nppCorporations] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { producerMarketLiveFromTurn: 1 } }
    ),
    corporationsCollection(db).countDocuments({ ceoType: "npp" }),
  ]);
  const path = await loadProducerPath(db, {
    turn: targetTurn,
    worldEpoch,
    liveFromTurn: config?.producerMarketLiveFromTurn,
  });
  const previousTurn = targetTurn - 1;
  let settledBudgetBasisByCorpId:
    Map<string, { revenue: number; incomePreDividends: number }> | undefined;
  if (path === "funded") {
    const settledTurns = producerEconomyTurnsCollection<{
      _id: string;
      status: string;
      nppBudgetBasis?: readonly NppBudgetBasisRow[];
    }>(db);
    const settledProjection = { projection: { _id: 1, status: 1, nppBudgetBasis: 1 } };
    const settled =
      (worldEpoch
        ? await settledTurns.findOne(
            { _id: JSON.stringify([worldEpoch, previousTurn]), status: "settled" },
            settledProjection
          )
        : null) ??
      (await settledTurns.findOne(
        { worldEpoch, turn: previousTurn, status: "settled" },
        settledProjection
      ));
    if (!settled) return { completed: false, corporations: 0, sectors: 0 };
    if (settled.nppBudgetBasis?.length) {
      settledBudgetBasisByCorpId = new Map(
        settled.nppBudgetBasis.map(([corporationId, revenue, incomePreDividends]) => [
          corporationId,
          { revenue, incomePreDividends },
        ])
      );
    } else {
      const history = await corporationHistoryCollection(db)
        .find(
          { turn: previousTurn },
          {
            projection: {
              corporationId: 1,
              revenue: 1,
              incomePreDividends: 1,
              currencyCode: 1,
              fxRateAtWrite: 1,
            },
          }
        )
        .toArray();
      if (history.length === 0) return { completed: false, corporations: 0, sectors: 0 };
      settledBudgetBasisByCorpId = new Map(
        history.map((row) => [
          row.corporationId.toString(),
          {
            revenue: readCorpEconomicAnchor(row.revenue, row.currencyCode, row.fxRateAtWrite ?? 1),
            incomePreDividends: readCorpEconomicAnchor(
              row.incomePreDividends ?? 0,
              row.currencyCode,
              row.fxRateAtWrite ?? 1
            ),
          },
        ])
      );
    }
  }
  // The half-turn key survives the hourly journal clear and its age pruning.
  const journal: JournalContext = {
    db,
    stage: 2,
    turn: nppSubhourJournalTurn(targetTurn),
    worldEpoch,
  };
  const result = await runJournaledStepWithOutput(
    journal,
    "nppCorporationDecisions",
    async () =>
      (await readTurnValueSettlement(db, "npp-relocation-plan", targetTurn)).applied
        ? "rerun"
        : "refuse",
    () =>
      processNppCorporationDecisions(db, targetTurn, now, true, undefined, {
        cohortParity: {
          modulus: nppCorporations >= 16 ? 4 : 2,
          remainder: targetTurn % (nppCorporations >= 16 ? 4 : 2),
        },
        batchRelocationCredit: true,
        ...(settledBudgetBasisByCorpId ? { settledBudgetBasisByCorpId } : {}),
      })
  );
  await runJournaledStep(journal, "nppManufacturingProjects", "refuse", () =>
    persistNppManufacturingProjects(db, result.manufacturingProductProjects)
  );
  await runJournaledStep(journal, "nppDivestment", "refuse", () =>
    deleteDivestedNppSectors(db, result.divestedSectorIds)
  );
  await runJournaledStep(journal, "nppSectorUpdates", "refuse", async () => {
    if (result.sectorUpdates.length > 0)
      await corporateSectorsCollection<Document>(db).bulkWrite(
        result.sectorUpdates.map(({ filter, update }) => ({
          updateOne: { filter, update },
        })) as AnyBulkWriteOperation<Document>[]
      );
  });
  await runJournaledStep(journal, "nppCorporationCash", "refuse", () =>
    applyCorporationCashWrites(
      db,
      result.corpUpdates.map(({ filter, update }) => ({ updateOne: { filter, update } })),
      result.foundingCashWitnesses ?? [],
      result.reinvestmentCashWitnesses ?? []
    )
  );
  const finance = await runJournaledStepWithOutput(
    journal,
    "nppConstructionFinance",
    "refuse",
    () =>
      attemptNppConstructionFinance({
        db,
        turn: targetTurn,
        requests: result.constructionFinanceRequests,
        backlogCount: result.constructionFinanceBacklogCount,
      })
  );
  await runJournaledStep(journal, "nppTechLedger", "refuse", async () => {
    if (result.techLedger.length > 0) {
      const flushed = await flushNppTechUnlockLedger(db, result.techLedger);
      const audit = buildTechUnlockFlushAudit(flushed);
      if (audit) recordAuditBulk([audit]);
    }
  });
  if (result.newSectors.length > 0) await insertNppNewSectors(db, journal, result.newSectors);
  else await runJournaledStep(journal, "nppNewSectors", "refuse", async () => undefined);
  if (result.constructionFinanceCandidateCount > 0)
    await runJournaledStep(journal, "nppFinanceAudit", "refuse", async () =>
      recordAuditBulk([
        {
          source: "turn",
          category: "corp",
          action: "corp.npp_construction_finance",
          phase: "corporationTurn",
          subject: { type: "corpBatch", name: "NPP private-sector construction" },
          outcome: "ok",
          meta: {
            candidates: result.constructionFinanceCandidateCount,
            attempted: result.constructionFinanceRequests.length,
            funded: finance.funded,
            pendingApproval: finance.pending,
            deferredOrRejected: finance.failed,
            failureReasons: finance.failureReasons,
            turn: targetTurn,
          },
        },
      ])
    );
  return {
    completed: true,
    corporations: result.corpUpdates.length,
    sectors: result.newSectors.length,
  };
}

/** Start eligible NPP product ventures in the post-turn sub-hour window. */
export async function runNppVentureStartsSubhour(
  db: Db,
  turn: number
): Promise<{ started: number }> {
  const enabled = await ventureDomainsEnabled(db);
  if (!enabled.media && !enabled.manufacturing) return { started: 0 };

  const [config, gameState, corporations, exchangeRatesByCurrency, commodityPrices] =
    await Promise.all([
      gameConfigCollection(db).findOne({ _id: "default" }),
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { currentYear: 1, preset: 1 } }
      ),
      corporationsCollection(db)
        .find({ ceoType: "npp", countryOwnerId: { $exists: false } })
        .toArray(),
      loadFxRatesByCurrency(db),
      commodityPricesCollection(db)
        .find(
          {},
          { projection: { commodity: 1, globalPrice: 1, basePrice: 1, reachablePrices: 1 } }
        )
        .toArray(),
    ]);
  if (corporations.length === 0) return { started: 0 };

  const corpIds = corporations.map((c) => c._id);
  const sectors = await corporateSectorsCollection(db)
    .find(
      { corporationId: { $in: corpIds } },
      {
        projection: {
          corporationId: 1,
          sectorType: 1,
          strategyId: 1,
          capitalStock: 1,
          plantCount: 1,
          mothballed: 1,
          countryId: 1,
          realizedRevenue: 1,
          revenue: 1,
          plantsPnl: 1,
        },
      }
    )
    .toArray();
  const sectorsByCorp = new Map<string, CorporateSector[]>();
  for (const sector of sectors) {
    const key = sector.corporationId.toString();
    const list = sectorsByCorp.get(key) ?? [];
    list.push(sector);
    sectorsByCorp.set(key, list);
  }

  const priceRatioByCommodity = new Map<string, number>();
  const reachablePriceRatioByCountry = new Map<string, Map<string, number>>();
  for (const cp of commodityPrices) {
    if (
      typeof cp.globalPrice === "number" &&
      typeof cp.basePrice === "number" &&
      Number.isFinite(cp.globalPrice / cp.basePrice) &&
      cp.globalPrice > 0 &&
      cp.basePrice > 0
    ) {
      priceRatioByCommodity.set(cp.commodity, cp.globalPrice / cp.basePrice);
    }
    if (typeof cp.basePrice === "number" && cp.basePrice > 0 && cp.reachablePrices) {
      for (const [countryId, price] of Object.entries(cp.reachablePrices)) {
        if (!(typeof price === "number" && price > 0)) continue;
        let byCommodity = reachablePriceRatioByCountry.get(countryId);
        if (!byCommodity) {
          byCommodity = new Map<string, number>();
          reachablePriceRatioByCountry.set(countryId, byCommodity);
        }
        byCommodity.set(cp.commodity, price / cp.basePrice);
      }
    }
  }

  const marketSystemMode = await getMarketSystemMode(config);
  const plantsEnabledForMarketShare = marketAtLeast(marketSystemMode, "plants");
  const starts = await startNppVentures(db, {
    turn,
    corporations,
    sectorsByCorp,
    exchangeRatesByCurrency,
    enabled,
    reserveAnchor: getNppCashFloorAnchor(
      plantsEnabledForMarketShare ? resolvePresetIdFromGameState(gameState) : undefined
    ),
    priceRatioOf: (commodity, countryId) =>
      reachablePriceRatioByCountry.get(countryId)?.get(commodity) ??
      priceRatioByCommodity.get(commodity),
    currentYear: gameState?.currentYear,
    techTreesEnabled: true,
  });
  return { started: starts.length };
}

/** Runs the side effects that follow sector processing and the bulk writes; returns the NPP sectors founded this turn. */
export async function runCorporationTurnSideEffects(args: CorporationTurnSideEffectInputs) {
  const sideEffects: Promise<unknown>[] = [];
  try {
    return await runCorporationTurnSideEffectsWork(args, sideEffects);
  } finally {
    await Promise.allSettled(sideEffects);
  }
}

type CorporationTurnSideEffectInputs = {
  db: Db;
  funded: Awaited<ReturnType<typeof runFundedProducerTurn>> | undefined;
  marketGovernorConfig: WithId<GameConfig> | null;
  phaseStartedAt: number;
  /** Deferred work queued before this phase began: the previous turn's leftovers. */
  priorDeferredWorkMark: number;
  turn: number | undefined;
  gameState: GameState | null;
  lookups: CorporationLookups;
  sectorTurnEnv: SectorTurnEnv;
  sectorOps: SectorUpdateOp[];
  now: Date;
  techTreesEnabled: boolean;
  groupMembership:
    | (GroupMembership & {
        parentControlByCorpId: Map<string, { corporationId: string; votingPercent: number }>;
      })
    | undefined;
  corpSnapshots: CorpSnapshot[];
  treasuryCashLedgerEnabled: boolean;
  mark: (label: string) => void;
  corpOps: AnyBulkWriteOperation<Corporation>[];
  market: MarketContext;
  brandLoyaltyUpdates: CorpLoyaltyUpdate[];
  qualityCorpUpdates: Map<string, number>;
  labour: LabourContext;
  labourWageIndexByState: Map<string, number>;
  automationIndexByState: Map<string, number>;
  labourDemandByState: Map<string, number>;
  labourDemandWageIndexByState: Map<string, number>;
  automationDisplacedByState: Map<string, number> | undefined;
  manufacturingDevelopmentCashOps: AnyBulkWriteOperation<Corporation>[];
  mediaProductSlatesEnabled: boolean;
  productVentureDomainsEnabled: Record<VentureDomain, boolean>;
  plantsEnabledForMarketShare: boolean;
  corpAuditEntries: ActionAuditInput[];
  equityPoolDividendAccruals: {
    corporationId: ObjectId;
    currency: CurrencyCode;
    amountLocal: number;
  }[];
  mediaOperatingModelsEnabled: boolean;
  currentYear: number | undefined;
  advertisingDeliveredAnchorBySellerId: Map<string, number>;
  settledMarketingSpendAnchorByBuyerId: Map<string, number>;
  monopolyChargeByCountry: import("@/lib/corporations/rules/monopolyChargeReceipts").MonopolyChargeTotals;
  politicalMediaMarketEnabled: boolean;
  politicalMediaOrders: PoliticalMediaOrderForClearing[];
  plannedPoliticalMediaOrders: Map<string, PoliticalMediaSettlementPlan>;
  mediaEditorialEnabled: boolean;
  newCommodityQuality: Map<CommodityType, number> | null;
  sectorFxSpreadFees: { fromCurrency: CurrencyCode; toCurrency: CurrencyCode; fee: number }[];
  thresholds?: TxThresholds;
  strikeEvents: {
    sectorId: string;
    sectorType: string;
    countryId: string;
    event:
      | "started"
      | "resolved_concession"
      | "resolved_waitout"
      | "resolved_banned"
      | "resolved_agreement";
  }[];
};

async function runCorporationTurnSideEffectsWork(
  args: CorporationTurnSideEffectInputs,
  sideEffects: Promise<unknown>[]
) {
  const {
    db,
    monopolyChargeByCountry,
    funded,
    marketGovernorConfig,
    phaseStartedAt,
    priorDeferredWorkMark,
    turn,
    gameState,
    lookups,
    sectorTurnEnv,
    sectorOps,
    now,
    techTreesEnabled,
    groupMembership,
    corpSnapshots,
    treasuryCashLedgerEnabled,
    mark,
    corpOps,
    market,
    brandLoyaltyUpdates,
    qualityCorpUpdates,
    labour,
    labourWageIndexByState,
    automationIndexByState,
    labourDemandByState,
    labourDemandWageIndexByState,
    automationDisplacedByState,
    manufacturingDevelopmentCashOps,
    mediaProductSlatesEnabled,
    productVentureDomainsEnabled,
    plantsEnabledForMarketShare,
    corpAuditEntries,
    equityPoolDividendAccruals,
    mediaOperatingModelsEnabled,
    currentYear,
    advertisingDeliveredAnchorBySellerId,
    settledMarketingSpendAnchorByBuyerId,
    politicalMediaMarketEnabled,
    politicalMediaOrders,
    plannedPoliticalMediaOrders,
    mediaEditorialEnabled,
    newCommodityQuality,
    sectorFxSpreadFees,
    strikeEvents,
    thresholds,
  } = args;
  const journal: JournalContext = {
    db,
    stage: resilienceStageOf(marketGovernorConfig),
    turn: typeof turn === "number" ? turn : (gameState?.currentTurn ?? 0),
    worldEpoch: gameState?.worldEpochId,
  };
  if (funded && typeof turn === "number" && gameState?.worldEpochId && corpSnapshots.length > 0) {
    sideEffects.push(
      persistNppDecisionBudgetBasis(db, gameState.worldEpochId, turn, corpSnapshots).catch(
        (error: unknown) => {
          logger.warn("corporationTurn", "Could not persist NPP decision budget basis", {
            turn,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      )
    );
  }
  await drainDeferredTurnWorkThrough(priorDeferredWorkMark);
  mark("priorDeferredWork");
  const dividendFundIds = new Map<string, ObjectId>();
  if (workerConfig.batchFundDividends() !== "off") {
    for (const snapshot of corpSnapshots) {
      if (!(snapshot.dividendPaidPerTurn > 0)) continue;
      for (const holder of lookups.corpById.get(snapshot.corpId.toString())?.shareholders ?? []) {
        if (holder.fundId && holder.shares > 0)
          dividendFundIds.set(holder.fundId.toString(), holder.fundId);
      }
    }
  }
  const dividendHoldingsTask = dividendFundIds.size
    ? import("@/lib/indexFunds/dividendPassThrough").then(({ prefetchFundDividendHoldings }) =>
        prefetchFundDividendHoldings(db, lookups.corpById, [...dividendFundIds.values()])
      )
    : undefined;
  void dividendHoldingsTask?.catch(() => undefined);
  await runProducerMarketShadowPhase(db, {
    // Never measure a shadow beside the live funded market in the same turn.
    // The shadow is telemetry inside this phase's timeout. Skip it when the
    // phase has already used most of its budget; a skipped turn only starts a
    // new shadow run next turn, a timed-out phase fails the economy.
    enabled:
      !funded &&
      marketGovernorConfig?.producerMarketShadowEnabled === true &&
      shadowFitsPhaseBudget(Date.now() - phaseStartedAt, PHASE_TIMEOUT_MS),
    turn: turn ?? gameState?.currentTurn ?? 0,
    worldEpoch: gameState?.worldEpochId,
    lookups,
    env: sectorTurnEnv,
    sectorOps,
    // Telemetry only: the market run, close and evidence finish after the turn.
    defer: deferAfterTurn,
  });

  // Phase 2b: NPP corporation AI decisions, budgets, expansion, dividends
  // Run before bulk writes so NPP decisions are applied this turn.
  const nppCompletedSubhour = await nppDecisionsHandledSubhour(
    db,
    journal,
    turn,
    gameState,
    marketGovernorConfig
  );
  const {
    corpUpdates: nppCorpUpdates,
    sectorUpdates: nppSectorUpdates,
    newSectors: nppNewSectors,
    divestedSectorIds: nppDivestedSectorIds,
    techLedger: nppTechLedger,
    foundingCashWitnesses = [],
    reinvestmentCashWitnesses = [],
    manufacturingProductProjects: nppManufacturingProductProjects,
    constructionFinanceRequests: nppConstructionFinanceRequests,
    constructionFinanceCandidateCount: nppConstructionFinanceCandidateCount,
    constructionFinanceBacklogCount: nppConstructionFinanceBacklogCount,
  } = nppCompletedSubhour
    ? {
        corpUpdates: [],
        sectorUpdates: [],
        newSectors: [],
        divestedSectorIds: [],
        techLedger: [],
        manufacturingProductProjects: [],
        constructionFinanceRequests: [],
        constructionFinanceCandidateCount: 0,
        constructionFinanceBacklogCount: 0,
      }
    : await runJournaledStepWithOutput(
        journal,
        "nppCorporationDecisions",
        async () =>
          (await readTurnValueSettlement(db, "npp-relocation-plan", turn ?? 0)).applied
            ? "rerun"
            : "refuse",
        async () => {
          const liveTurn =
            turn !== undefined &&
            turn > 2 &&
            gameState?.isActive &&
            gameState.isProcessing &&
            gameState.processingKind === "turn" &&
            !isSingleplayer();
          const mode = liveTurn
            ? await gameConfigCollection(db).findOne(
                { _id: "default" },
                { projection: { simSandbox: 1 } }
              )
            : null;
          const cohortModulus =
            lookups.corporations.filter((corp) => corp.ceoType === "npp").length >= 16 ? 4 : 2;
          return processNppCorporationDecisions(db, turn ?? 0, now, techTreesEnabled, {
            groupMembership,
            ...(liveTurn && !mode?.simSandbox
              ? {
                  cohortParity: {
                    modulus: cohortModulus,
                    remainder: turn % cohortModulus,
                  },
                }
              : {}),
            corporations: corporationsWithReservedTaxCash(
              lookups.corporations,
              corpSnapshots,
              lookups.exchangeRatesByCurrency,
              treasuryCashLedgerEnabled
            ),
            ...(funded
              ? {
                  settledBudgetBasisByCorpId: new Map(
                    corpSnapshots.map(({ corpId, revenue, incomePreDividends }) => [
                      corpId.toString(),
                      { revenue, incomePreDividends },
                    ])
                  ),
                }
              : {}),
            issuerBondsByCorpId: lookups.bondsByCorpId,
            heldBondsByCorpId: lookups.bondsHeldByCorpId,
            globalSectors: [...lookups.sectorsByCorp.values()].flat(),
            fxByCurrency: lookups.exchangeRatesByCurrency,
            states: [...lookups.stateCountryMap].map(([_id, countryId]) => ({
              _id,
              countryId: countryId as State["countryId"],
            })),
            batchRelocationCredit: true,
          });
        }
      );
  mark("nppCorpDecisions");

  if (!nppCompletedSubhour)
    await runJournaledStep(journal, "nppManufacturingProjects", "refuse", () =>
      persistNppManufacturingProjects(db, nppManufacturingProductProjects)
    );
  mark("nppManufacturingProjects");

  corpOps.push(...groupForecastWriteOps(market, lookups));
  for (const snapshot of corpSnapshots) {
    const distribution = funded?.deferredDistributions?.get(snapshot.corpId.toHexString());
    if (distribution) snapshot.deferredProducerDistributions = distribution;
    if (distribution && (marketGovernorConfig?.nppDividendAfterTaxStage ?? 0) >= 1)
      snapshot.distributionAfterTax = true;
  }
  // Merge NPP corp updates into the main corpOps
  for (const nppUpdate of nppCorpUpdates) {
    corpOps.push({
      updateOne: {
        filter: nppUpdate.filter,
        update: nppUpdate.update,
      },
    });
  }

  // Merge brand-loyalty updates (A2). Separate $set ops keyed by corp _id, they
  // only touch brandLoyalty/brandPostureNorm, so they compose with the main
  // corp $set for the same doc (Mongo merges multiple bulk ops per document).
  for (const lu of brandLoyaltyUpdates) {
    corpOps.push({
      updateOne: {
        filter: { _id: new ObjectId(lu.corpId) },
        update: {
          $set: {
            brandLoyalty: Math.round(lu.loyalty * 100) / 100,
            brandPostureNorm: Math.round(lu.postureNorm * 10000) / 10000,
          },
        },
      },
    });
  }

  // Merge quality updates (averageQuality per corp).
  for (const [corpId, q] of qualityCorpUpdates) {
    corpOps.push({
      updateOne: {
        filter: { _id: new ObjectId(corpId) },
        update: { $set: { averageQuality: q } },
      },
    });
  }

  // Merge NPP sector growth-rate updates into sectorOps
  for (const nppSectorUpdate of nppSectorUpdates) {
    sectorOps.push({
      updateOne: {
        filter: nppSectorUpdate.filter,
        update: nppSectorUpdate.update,
      },
    });
  }

  // Divestment and labour indices write separate collections.
  await Promise.all([
    nppCompletedSubhour ? Promise.resolve() : deleteDivestedNppSectors(db, nppDivestedSectorIds),
    persistLabourIndices({
      db,
      wagesEnabled: labour.wagesEnabled,
      labourWageIndexByState,
      automationIndexByState,
      journal,
      turn,
    }),
  ]);
  mark("nppDivestment+labourIndices");

  // Record current-turn corporate labour demand for every region. The metric
  // engine combines it with this turn's labour force after computing supply.
  // Deliberately not gated on the labour system being on.
  await persistLabourDemand({
    db,
    labourDemandByState,
    labourDemandWageIndexByState,
    automationDisplacedByState,
    turn,
  });
  mark("labourDemand");

  // Phase 3: Bulk write sector and corp updates
  // Every op is keyed by its sector `_id`; ops on one sector (the flip-turn
  // `$push` after the main update) stay together and in order.
  const sectorPlan = Promise.withResolvers<void>();
  const cashPlan = Promise.withResolvers<void>();
  void sectorPlan.promise.catch(() => undefined);
  void cashPlan.promise.catch(() => undefined);
  const waitForCashPlan = () => {
    sectorPlan.resolve();
    return cashPlan.promise;
  };
  const waitForSectorPlan = () => {
    cashPlan.resolve();
    return sectorPlan.promise;
  };
  const writeSectors = async () => {
    const started = performance.now();
    const applied = await applyJournaledOps(
      journal,
      "sectorWrites",
      sectorOps as AnyBulkWriteOperation<Document>[],
      async (chunk) => {
        await waitForCashPlan();
        await partitionedBulkWrite(corporateSectorsCollection<Document>(db), chunk, 8);
      },
      { parallelById: true }
    );
    await waitForCashPlan();
    // After the sector writes, which carry each sector's own stamp: a sector
    // founded before the next run catches its builds up from this turn.
    if (typeof turn === "number") {
      await gameStateCollection(db).updateOne(
        { _id: "current" },
        { $set: { buildDeliverySettledTurn: turn } }
      );
    }
    recordPhaseSubstep("sideEffects.sectorBulkWrite", performance.now() - started);
    mark("sectorBulkWrite");
    return applied;
  };
  const writeCash = async () => {
    const mediaAdvertisingPushedBuyerIds: string[] = [];
    const manufacturingAdvertisingPushedBuyerIds: string[] = [];
    for (const operation of corpOps) {
      if (!("updateOne" in operation)) continue;
      const update = operation.updateOne.update;
      if (Array.isArray(update) || !update || !("$push" in update)) continue;
      const pushed = update.$push as Record<string, unknown> | undefined;
      const id = operation.updateOne.filter._id;
      if (!(id instanceof ObjectId)) continue;
      if (pushed?.mediaProductAdvertisingObligationsV1)
        mediaAdvertisingPushedBuyerIds.push(id.toHexString());
      if (pushed?.manufacturingProductAdvertisingObligationsV2)
        manufacturingAdvertisingPushedBuyerIds.push(id.toHexString());
    }
    if (corpOps.length > 0 || manufacturingDevelopmentCashOps.length > 0) {
      // Product development is capitalized separately, after operating P&L. The
      // explicit sequence keeps its live cash guard from racing unordered corpOps.
      const devStarted = performance.now();
      await applyOperatingCashThenDevelopmentCash({
        productLinesV2Enabled: lookups.productLinesV2Enabled,
        db,
        operations: manufacturingDevelopmentCashOps,
        turn: typeof turn === "number" ? turn : 1,
        corporations: lookups.corporations,
        corpById: lookups.corpById,
        advertisingFieldsProjected: true,
        mediaAdvertisingPushedBuyerIds,
        manufacturingAdvertisingPushedBuyerIds,
        snapshots: corpSnapshots,
        exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
        bondsByCorpId: lookups.bondsByCorpId,
        sectorsByCorp: lookups.sectorsByCorp,
        corporateLoanDebtByCorpId: lookups.corporateLoanDebtByCorpId,
        mediaProductSlatesEnabled,
        journal,
        applyOperatingCashWrites: async () => {
          if (corpOps.length === 0) return waitForSectorPlan();
          const cashStarted = performance.now();
          await applyCorporationCashWrites(
            db,
            corpOps as AnyBulkWriteOperation<Document>[],
            foundingCashWitnesses,
            reinvestmentCashWitnesses,
            (plan) =>
              applyJournaledOps(
                journal,
                "corporationCash",
                plan,
                async (chunk) => {
                  await waitForSectorPlan();
                  await partitionedBulkWrite(corporationsCollection<Document>(db), chunk, 8);
                },
                { parallelById: true }
              )
          );
          await waitForSectorPlan();
          recordPhaseSubstep("sideEffects.corpCashWrites", performance.now() - cashStarted);
          mark("corpCashWrites");
          if (treasuryCashLedgerEnabled) {
            const { settleCorporateOperatingCash } = await import("./operatingCashSettlement");
            const treasuryContext: TreasuryCashContext = {
              turn: turn ?? gameState?.currentTurn ?? 1,
              preset: gameState?.preset ?? DEFAULT_SEED_PRESET,
              ledgerShadowEnabled: marketGovernorConfig?.ledgerShadow === true,
              treasuryCashLedgerEnabled: true,
              rates: lookups.exchangeRatesByCurrency,
              treasuryCurrencies: new Map(
                lookups.federalBudgets.map((budget) => [
                  String(budget.countryId),
                  snapshotTreasuryCurrency({
                    countryId: String(budget.countryId),
                    currencyCode: budget.currencyCode as CurrencyCode | undefined,
                  }),
                ])
              ),
            };
            const opCashStarted = performance.now();
            await settleCorporateOperatingCash(
              db,
              corpSnapshots,
              turn ?? gameState?.currentTurn ?? 1,
              now,
              undefined,
              treasuryContext
            );
            recordPhaseSubstep(
              "sideEffects.operatingCashSettlement",
              performance.now() - opCashStarted
            );
            mark("operatingCashSettlement");
            const monopolyStarted = performance.now();
            await settleMonopolyChargeReceipts(
              db,
              monopolyChargeByCountry,
              turn ?? gameState?.currentTurn ?? 1,
              now,
              treasuryContext
            );
            recordPhaseSubstep(
              "sideEffects.monopolyChargeReceipts",
              performance.now() - monopolyStarted
            );
            mark("monopolyChargeReceipts");
          }
        },
      });
      recordPhaseSubstep("sideEffects.developmentCash", performance.now() - devStarted);
      mark("developmentCash");
    } else await waitForSectorPlan();
  };
  const startSideEffect = <T>(task: Promise<T>) => {
    sideEffects.push(task);
    void task.catch(() => undefined);
    return task;
  };
  const publishEditorial = async (settledOrders: SettledPoliticalAttentionOrder[]) => {
    if (mediaEditorialEnabled && mediaOperatingModelsEnabled && market.editorialOutletsByState) {
      const outletsByState = addSettledPoliticalAttention({
        commercialOutletsByState: new Map(
          [...market.editorialOutletsByState].map(([stateId, outlets]) => [
            stateId,
            outlets.map((outlet) => ({
              ...outlet,
              attentionUnits: outlet.attentionUnits ?? 0,
            })),
          ])
        ),
        settledOrders,
        stanceByCorporationId: new Map(
          [...lookups.corpById].map(([corporationId, corporation]) => [
            corporationId,
            {
              economic: corporation.editorialStance?.economic ?? 0,
              social: corporation.editorialStance?.social ?? 0,
            },
          ])
        ),
      });
      await runJournaledStep(journal, "mediaEditorialSettled", "refuse", () =>
        applyMediaEditorialEffects({
          db,
          turn: turn ?? gameState?.currentTurn ?? 0,
          outletsByState,
          lawLeversByCountry: lookups.lawLeversByCountry,
        })
      );
    }
  };
  const ventureStartsHandledSubhour =
    gameState !== null &&
    turn !== undefined &&
    nppPhaseCompletedSubhour(
      { gameState, config: marketGovernorConfig, newTurn: turn },
      "nppVentureStarts"
    );
  const ventureStarts = startSideEffect(
    (async () => {
      if (
        !ventureStartsHandledSubhour &&
        (productVentureDomainsEnabled.media || productVentureDomainsEnabled.manufacturing)
      ) {
        try {
          // Computer-run companies start their own products first; the debit,
          // events and outcome then run through the same path as a player's.
          await runJournaledStep(journal, "nppVentureStarts", "refuse", () =>
            startNppVentures(db, {
              turn: typeof turn === "number" ? turn : 1,
              corporations: lookups.corporations,
              sectorsByCorp: lookups.sectorsByCorp,
              exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
              enabled: productVentureDomainsEnabled,
              reserveAnchor: getNppCashFloorAnchor(
                plantsEnabledForMarketShare ? lookups.preset : undefined
              ),
              priceRatioOf: (commodity, countryId) =>
                lookups.reachablePriceRatioByCountry?.get(countryId)?.get(commodity as never) ??
                lookups.priceRatioByCommodity.get(commodity as never),
              currentYear: gameState?.currentYear,
              techTreesEnabled: true,
            })
          );
        } catch (error) {
          if (error instanceof CorporationTurnStepRefusedError) throw error;
          logger.error("corporationTurn", "NPP product venture start failed", error);
        }
        mark("nppVentureStarts");
      }
    })()
  );
  startSideEffect(
    (async () => {
      // Persist per-commodity output quality for next turn's input pillar (quality
      // propagation). Upsert by commodity so the lagged read above stays one turn behind.
      if (newCommodityQuality && newCommodityQuality.size > 0) {
        await commodityQualityCollection<Document>(db).bulkWrite(
          [...newCommodityQuality].map(([commodity, quality]) => ({
            updateOne: {
              filter: { commodity },
              update: { $set: { commodity, quality, turn: turn ?? 0, updatedAt: now } },
              upsert: true,
            },
          }))
        );
      }
    })()
  );
  startSideEffect(
    (async () => {
      // Route the reduced FX spreads skimmed from foreign operating income into the
      // CB system (reserve slice → corp's home CB in the source currency; revenue →
      // source-currency CB). Already deducted from the corp's credited income above.
      await runJournaledStep(journal, "conversionSpreads", "rerun", () =>
        distributeConversionSpreadsBatch(db, sectorFxSpreadFees, {
          key: `corporation-operating-fx:${turn ?? 0}`,
          turn: turn ?? 0,
        })
      );
    })()
  );
  const earlyEditorial = !politicalMediaMarketEnabled
    ? startSideEffect(publishEditorial([]))
    : undefined;
  // Both journals freeze their plans before either bulk applies, so recovery
  // can replay both even if one lane has already changed the opening data.
  const sectorWrites = writeSectors().catch((error: unknown) => {
    sectorPlan.reject(error);
    throw error;
  });
  const cashWrites = writeCash().catch((error: unknown) => {
    cashPlan.reject(error);
    throw error;
  });
  const cashAndSectorWrites = Promise.allSettled([sectorWrites, cashWrites]);
  startSideEffect(
    sectorWrites.then(async () => {
      // Contracts read the post-bulkWrite snapshot, so this turn's mothball and
      // production-policy writes are visible to matching.
      if (
        !gameState ||
        turn === undefined ||
        !nppPhaseCompletedSubhour(
          { gameState, config: marketGovernorConfig, newTurn: turn },
          "nppSupplyAgreements"
        )
      ) {
        const started = performance.now();
        await runJournaledStep(journal, "nppSupplyAgreements", "refuse", () =>
          processNppSupplyAgreements(db, turn ?? 0, now, market.plantsEnabled, {
            config: marketGovernorConfig ?? null,
            gameState,
          })
        );
        recordPhaseSubstep("sideEffects.nppSupplyAgreements", performance.now() - started);
      }
      mark("nppSupplyAgreements");
    })
  );
  for (const result of await cashAndSectorWrites)
    if (result.status === "rejected") throw result.reason;
  if (productVentureDomainsEnabled.media || productVentureDomainsEnabled.manufacturing) {
    await ventureStarts;
    try {
      await runJournaledStep(journal, "productVentures", "refuse", () =>
        processProductVentures({
          db,
          turn: typeof turn === "number" ? turn : 1,
          corporations: lookups.corporations,
          sectorsByCorp: lookups.sectorsByCorp,
          exchangeRatesByCurrency: lookups.exchangeRatesByCurrency,
          enabled: productVentureDomainsEnabled,
        })
      );
    } catch (error) {
      if (error instanceof CorporationTurnStepRefusedError) throw error;
      // A venture fault must never stop the corporation turn.
      logger.error("corporationTurn", "product venture processing failed", error);
    }
    mark("productVentures");
  }
  const constructionFinance = nppCompletedSubhour
    ? { funded: 0, pending: 0, failed: 0, failureReasons: {} }
    : await runJournaledStepWithOutput(journal, "nppConstructionFinance", "refuse", () =>
        attemptNppConstructionFinance({
          db,
          turn: turn ?? 0,
          requests: nppConstructionFinanceRequests,
          backlogCount: nppConstructionFinanceBacklogCount,
        })
      );
  mark("nppConstructionFinance");
  if (nppConstructionFinanceCandidateCount > 0) {
    corpAuditEntries.push({
      source: "turn",
      category: "corp",
      action: "corp.npp_construction_finance",
      phase: "corporationTurn",
      subject: { type: "corpBatch", name: "NPP private-sector construction" },
      outcome: "ok",
      meta: {
        candidates: nppConstructionFinanceCandidateCount,
        attempted: nppConstructionFinanceRequests.length,
        funded: constructionFinance.funded,
        pendingApproval: constructionFinance.pending,
        deferredOrRejected: constructionFinance.failed,
        failureReasons: constructionFinance.failureReasons,
        turn,
      },
    });
  }
  const techLedger = startSideEffect(
    (async () => {
      // Emit only for NPP unlocks proven applied above; the flush dedupes and
      // refunds any debit whose ledger row cannot be persisted.
      if (nppTechLedger.length > 0) {
        const techFlush = await flushNppTechUnlockLedger(db, nppTechLedger);
        const techAudit = buildTechUnlockFlushAudit(techFlush);
        if (techAudit) corpAuditEntries.push(techAudit);
      }
      mark("nppTechLedger");
    })()
  );
  const handledSubhour = (phase: Parameters<typeof nppPhaseCompletedSubhour>[1]) =>
    gameState !== null &&
    turn !== undefined &&
    nppPhaseCompletedSubhour({ gameState, config: marketGovernorConfig, newTurn: turn }, phase);
  const startProspectingAndTreasury = () =>
    startSideEffect(
      techLedger.then(async () => {
        if (!handledSubhour("nppProspecting")) {
          const started = performance.now();
          const nppProspects = await runJournaledStepWithOutput(
            journal,
            "nppProspecting",
            "refuse",
            () =>
              processNppProspecting(db, turn ?? 0, now, {
                prospectingEnabled: marketGovernorConfig?.prospectingEnabled === true,
                lawLeversByCountry: lookups.lawLeversByCountry,
                lawLeversByState: lookups.lawLeversByState,
              })
          );
          recordPhaseSubstep("sideEffects.nppProspecting", performance.now() - started);
          if (nppProspects > 0) mark("nppProspecting");
        }

        if (!handledSubhour("nppCorpTreasury")) {
          const started = performance.now();
          const settledSectorWrites = await sectorWrites;
          const treasurySectors =
            settledSectorWrites === "planned" || settledSectorWrites === "direct"
              ? projectTreasurySectors(lookups.sectorsByCorp, sectorOps, nppDivestedSectorIds)
              : undefined;
          const nppTreasury = await runJournaledStepWithOutput(
            journal,
            "nppCorpTreasury",
            "refuse",
            () =>
              processNppCorpTreasury(db, turn ?? 0, now, {
                exchangeRates: lookups.observedExchangeRatesByCurrency,
                sectorsByCorp: treasurySectors,
                thresholds,
                ledgerShadow: marketGovernorConfig?.ledgerShadow === true,
              })
          );
          recordPhaseSubstep("sideEffects.nppCorpTreasury", performance.now() - started);
          if (nppTreasury > 0) mark("nppCorpTreasury");
        }

        if (!handledSubhour("nppCapitalActions")) {
          const started = performance.now();
          const nppCapitalActions = await runJournaledStepWithOutput(
            journal,
            "nppCapitalActions",
            "refuse",
            () =>
              processNppCapitalActions(db, turn ?? 0, now, {
                exchangeRates: lookups.observedExchangeRatesByCurrency,
                thresholds,
              })
          );
          recordPhaseSubstep("sideEffects.nppCapitalActions", performance.now() - started);
          if (
            nppCapitalActions.workingCapitalLoans +
              nppCapitalActions.ordinaryBonds +
              nppCapitalActions.sectorAcquisitions +
              nppCapitalActions.shareBuybacks +
              nppCapitalActions.shareIssues >
            0
          ) {
            mark("nppCapitalActions");
          }
        }
      })
    );
  if (!politicalMediaMarketEnabled) startProspectingAndTreasury();
  // One read plus one bulk write, instead of two serial round trips per
  // accrual against a collection holding one document per currency. Missing
  // pools are still skipped rather than upserted, preserving the legacy sink
  // on pre-migration worlds.
  await runJournaledStep(journal, "equityPoolDividends", "refuse", () =>
    creditEquityPoolsBatch(db, equityPoolDividendAccruals, "dividendsIn", now)
  );
  mark("equityPoolDividends");
  mark("sector+corp bulkWrites");

  // Advertising agreements attribute the spend this turn already settled across
  // each buyer's agreements and spot. Attribution only: no cash, revenue, or
  // market write. Gate off performs zero advertising reads or writes.
  if (mediaOperatingModelsEnabled) {
    const advertisingSectorsByCorp = new Map<string, CoverageSectorInput[]>();
    for (const [corpId, sectors] of lookups.sectorsByCorp) {
      advertisingSectorsByCorp.set(
        corpId,
        sectors.map((sector) => ({
          stateId: sector.stateId,
          revenue: sector.revenue,
          sectorType: sector.sectorType,
          countryId: sector.countryId,
          mothballed: sector.mothballed,
          embargoSuspended: sector.embargoSuspended,
          activeCapacityPercent: sector.activeCapacityPercent,
          strategyId: sector.strategyId,
        }))
      );
    }
    await processAdvertisingTurn(db, {
      enabled: true,
      turn: turn ?? gameState?.currentTurn,
      year: currentYear,
      corpsById: lookups.corpById,
      sectorsByCorp: advertisingSectorsByCorp,
      fxByCurrency: lookups.exchangeRatesByCurrency,
      deliveredAnchorBySellerId: advertisingDeliveredAnchorBySellerId,
      settledSpendAnchorByBuyerId: settledMarketingSpendAnchorByBuyerId,
    });
    mark("advertisingSettlement");
  }

  const currentTurnNumber = turn ?? gameState?.currentTurn ?? 0;
  // One journaled move per order, one bulk receipt write for the cohort, and
  // every settled order's effect applied in bulk. See the module for the move
  // shape and the refusal path.
  const {
    plannedUnitsBySectorId: plannedPoliticalUnitsBySectorId,
    paidSellerBySectorId: paidPoliticalSellerBySectorId,
    settledOrders: settledPoliticalMediaOrders,
  } = politicalMediaMarketEnabled
    ? await settlePoliticalMediaOrdersTurn({
        db,
        orders: politicalMediaOrders,
        turn: turn ?? 0,
        currentTurnNumber,
        plannedByOrderId: plannedPoliticalMediaOrders,
        mediaProductSlatesEnabled,
      })
    : {
        plannedUnitsBySectorId: new Map<string, number>(),
        paidSellerBySectorId: new Map<string, PaidPoliticalMediaSellerAmount>(),
        settledOrders: [] as SettledPoliticalAttentionOrder[],
      };
  if (politicalMediaMarketEnabled) mark("politicalMediaOrders");

  if (mediaProductSlatesEnabled && lookups.mediaProductProjectsBySectorId) {
    const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
    const attributions: ReturnType<typeof attributeMediaProductSales> = [];
    const strategyIdBySectorId = new Map<string, string>();
    for (const sectors of lookups.sectorsByCorp.values()) {
      for (const sector of sectors) {
        if (typeof sector.strategyId === "string") {
          strategyIdBySectorId.set(sector._id.toString(), sector.strategyId);
        }
      }
    }
    for (const [sectorId, projects] of lookups.mediaProductProjectsBySectorId) {
      const clearing = market.clearingBySectorId?.get(sectorId);
      const strategyId = strategyIdBySectorId.get(sectorId);
      if (!clearing?.deliveredUnitsByCommodity || !strategyId) continue;
      const reconciled = reconcileMediaProductDelivery({
        clearing,
        plannedPoliticalUnits: plannedPoliticalUnitsBySectorId.get(sectorId) ?? 0,
        paidPoliticalSeller: paidPoliticalSellerBySectorId.get(sectorId) ?? {
          units: 0,
          amountAnchor: 0,
        },
      });
      attributions.push(
        ...attributeMediaProductSales({
          projects,
          clearing: reconciled.clearing,
          basePrices,
          turn: currentTurnNumber,
          strategyId,
          paidPoliticalUnitsByCommodity: reconciled.paidPoliticalUnitsByCommodity,
          paidPoliticalRevenueAnchorByCommodity: reconciled.paidPoliticalRevenueAnchorByCommodity,
        })
      );
    }
    await runJournaledStep(journal, "mediaProductSales", "refuse", () =>
      persistMediaProductSales(db, attributions)
    );
  }

  const editorial =
    earlyEditorial ?? startSideEffect(publishEditorial(settledPoliticalMediaOrders));
  if (politicalMediaMarketEnabled) startProspectingAndTreasury();
  startSideEffect(
    editorial.then(() =>
      runInLanes(strikeEvents, 8, ({ sectorType, countryId, event }) =>
        event === "started"
          ? fireStrikeStartedPulse(db, sectorType, countryId)
          : fireStrikeResolvedPulse(db, sectorType, countryId)
      )
    )
  );
  const sideEffectsWait = performance.now();
  await Promise.all(sideEffects);
  recordPhaseSubstep("sideEffects.awaitAll", performance.now() - sideEffectsWait);
  await dividendHoldingsTask?.catch(() => undefined);
  return { nppNewSectors };
}

// Treasury sizes the cash buffer from closing sector revenue, including divestitures.
function projectTreasurySectors(
  sectorsByCorp: CorporationLookups["sectorsByCorp"],
  operations: SectorUpdateOp[],
  divested: readonly ObjectId[]
): (
  corpId: string
) =>
  | readonly Pick<CorporateSector, "stateId" | "countryId" | "revenue" | "realizedRevenue">[]
  | undefined {
  const removed = new Set(divested.map(sectorIdHex));
  const changes = new Map<string, Partial<CorporateSector>>();
  for (const { updateOne } of operations) {
    const id = updateOne.filter._id;
    const set = updateOne.update.$set;
    if (!(id instanceof ObjectId) || !set) continue;
    const { revenue, realizedRevenue, countryId } = set;
    if (revenue === undefined && realizedRevenue === undefined && countryId === undefined) continue;
    const key = sectorIdHex(id);
    changes.set(key, {
      ...changes.get(key),
      ...(typeof revenue === "number" ? { revenue } : {}),
      ...(typeof realizedRevenue === "number" ? { realizedRevenue } : {}),
      ...(typeof countryId === "string"
        ? { countryId: countryId as CorporateSector["countryId"] }
        : {}),
    });
  }
  return (corpId: string) =>
    sectorsByCorp
      .get(corpId)
      ?.flatMap<Pick<CorporateSector, "stateId" | "countryId" | "revenue" | "realizedRevenue">>(
        (sector) => {
          const id = sectorIdHex(sector._id);
          if (removed.has(id)) return [];
          const set = changes.get(id);
          return set
            ? [
                {
                  stateId: sector.stateId,
                  countryId: set.countryId ?? sector.countryId,
                  revenue: set.revenue ?? sector.revenue,
                  realizedRevenue: set.realizedRevenue ?? sector.realizedRevenue,
                },
              ]
            : [sector];
        }
      );
}
