import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { commitSiteCashMutation } from "@/lib/corporations/siteCashMutation";
import { ownerRestartFields } from "@/lib/corporations/commands/sectorOperations/ownerRestart";
import { rejectWhileTurnProcessing } from "./turnGuard";
import { retireSectorPlants } from "./retireSectorPlants";
import {
  placeStrategyBuildSite,
  prepareStrategyBuildSite,
  strategyBuildSiteIdentity,
} from "./strategyBuildSite";
import { loadWholePlantsOn } from "@/lib/corporations/wholePlants/stage";
import { wholePlantsOn as resolveWholePlantsOn } from "@/lib/corporations/wholePlants/rules";
import { resolvePlantBuildPriceScale } from "@/lib/corporations/rules/capacityEconomy";
import { resolveLegacyTechContext, resolveLegacyTechMode } from "@/lib/techTree/rules/legacyTech";
import {
  loadBatchCapexCommodityPrices,
  loadBatchGameConfig,
  resolveBatchReserveTurns,
  resolveBatchStrengthUpkeepStage,
  toCapexLiveBomConfig,
  type CapacityBuildBatchContext,
} from "./capacityBuildBatchContext";
import { loadPlantBuildPriceScale } from "@/lib/corporations/plantBuildPriceScale";
import { loadCapexLiveBomContext } from "@/lib/corporations/capexLiveBom";
import { pacedBuildTurns, queuedUndeliveredUnitsTotal } from "@/lib/corporations/rules/capexPacing";
import {
  CAPEX_ESCROW_BUFFER_RATE,
  isMaterialBuildOrder,
  materialBuildOrderFromCost,
  materialOrderCancelRefundAnchor,
  materialOrderDeliveredFraction,
  toMaterialBuildOrderFields,
  topUpMaterialBuildOrder,
} from "@/lib/corporations/rules/materialCapex";
import { isWholePlantOrder } from "@/lib/corporations/wholePlants/rules";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import {
  rejectConstructionFinance,
  requestConstructionFinance,
} from "@/lib/banking/constructionFinance";
import { cancelFinancedConstruction } from "@/lib/banking/constructionCancellation";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkForeignInvestmentSanctions } from "@/lib/trade/queries/investmentSanctions";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import type { Corporation, CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";
import { isStrategyBuildSite } from "@/lib/corporations/sectorLocation";
import { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { checkInvestmentSanctions } from "@/lib/trade/queries/investmentSanctions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { safeDistributeConversionSpread } from "@/lib/currency/marketMaker";
import { corpToSectorCountrySpread } from "@/lib/currency/sectorFxSpread";
import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";
import {
  operatingReserveCheck,
  operatingReserveMessage,
} from "@/lib/corporations/rules/operatingReserve";
import {
  loadOperatingReserve,
  type OperatingReserveQuote,
} from "@/lib/corporations/operatingReserveGuard";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { loadFundedBuildDemand } from "@/lib/corporations/loadFundedBuildDemand";
import {
  demandAdjustedSharePercent,
  shareCoverages,
} from "@/lib/corporations/rules/dominanceDemandCoverage";
import {
  fetchAttackerDefenderShares,
  fetchCorporationNationalSectorSharePercent,
  fetchSectorCompetitorCount,
  fetchSectorMarketSharePercent,
} from "@/lib/corporations/marketShare";
import {
  queueUndeliveredCost,
  undeliveredCost,
  undeliveredUnits,
} from "@/lib/corporations/buildDelivery";
import {
  commodityDominanceFor,
  loadCommodityDominanceContext,
} from "@/lib/corporations/commodityDominanceContext";
import { resolveCountryPrimeRate } from "@/lib/corporations/sectorGrowthCost";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { emitBuildCapexTx } from "@/lib/corporations/capexTxLog";
import { recordCapacityDecisionBestEffort } from "@/lib/corporations/capacityDecisionTelemetry/persistence";
import { classifyCorporationManagement } from "@/lib/corporations/balanceAudit/rules";
import { getMarketSystemMode, isMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { loadStrengthUpkeepStage, upkeptDominanceShield } from "@/lib/corporations/strengthUpkeep";
import { loadLegacyTechContext } from "@/lib/corporations/techTree/legacyTechContext";
import {
  CAPACITY_BUILD_CANCEL_REFUND,
  CAPACITY_BUILD_TURNS,
  techBuildTurns,
  computeBuildCost,
} from "@/lib/constants/capacityEconomy";
import { buildCapacitySchema, type BuildCapacityBody } from "./buildCapacitySchema";
import {
  dominanceDensityFactor,
  getDominanceGrowthCostMultiplier,
  getNationalDominanceGrowthCostMultiplier,
} from "@/lib/constants/corporations";
import {
  retailCapacityExpansionPaused,
  retailDemandTransitionTurnsRemaining,
} from "@/lib/market/retailDemandTransition";

import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

/**
 * Sector capacity commands (plants tier, P3a of the buildable-sectors plan).
 *
 * Under `marketSystemMode >= "plants"` a sector's `capitalStock` IS its
 * productive capacity and revenue is derived from it, so capacity is the only
 * thing a CEO can buy to grow output. This route is how they buy it:
 *
 *   build      — pay now, capacity arrives CAPACITY_BUILD_TURNS(type) turns later
 *   cancel     — drop an outstanding order, refund CAPACITY_BUILD_CANCEL_REFUND
 *   mothball   — cold-stow the plants: no output, upkeep only
 *   reactivate — bring them back (free, no cooldown in v1)
 *
 * Every action is plants-gated: below that tier capacity is still a haircut on
 * a revenue nameplate that the growth slider drives, and a build order would
 * have nothing coherent to do.
 *
 * Conventions follow `expandSector` / `setSectorGrowth` exactly: basic auth →
 * rate limit → body parse → corp-actions gate → resolve corp → CEO check →
 * work → audit-spine entry via `logEconomicAction`.
 */

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * Most outstanding build orders one sector may hold. `buildQueue` lives inline
 * on the sector document and is rewritten whole by this command, so an
 * unbounded queue is a document-growth DoS, not just untidy. Well above any
 * legitimate play pattern.
 */
const MAX_OUTSTANDING_BUILD_ORDERS = 20;

/*
 * Compare-and-swap guard for the inline `buildQueue`.
 * This command writes the queue with a whole-array `$set` from a snapshot.
 * Matching the exact array we read prevents lost updates (double refunds,
 * dropped orders) and makes a command racing a landing turn fail safely
 * with a 409 instead of clobbering.
 */
function capacityMutationFilter(sector: CorporateSector): Record<string, unknown> {
  return {
    corporationId: sector.corporationId,
    forSale: null,
    constructionPropertyTransition: { $exists: false },
    "constructionFinancing.status": { $nin: ["awaiting_approval", "funding"] },
  };
}

function queueCasFilter(sector: CorporateSector): Record<string, unknown> {
  return {
    ...capacityMutationFilter(sector),
    ...(Array.isArray(sector.buildQueue)
      ? { buildQueue: sector.buildQueue }
      : { buildQueue: { $in: [null, []] } }),
  };
}

/**
 * The sector's CIP total: paid cost still UNDER construction as of `currentTurn`.
 * For a smooth order this falls as capacity is delivered. The command uses this
 * for its response; sectorTurn is the only writer of the stored field.
 */
function cipTotal(queue: SectorBuildOrder[], currentTurn: number): number {
  return queueUndeliveredCost(queue, currentTurn);
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/build
 * Capacity build / cancel / mothball / reactivate. CEO only, plants tier only.
 */
export async function buildCapacity(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    // Own bucket at the money-moving siblings' rate (buyListedSector 10/min,
    // abandonSector 10/min) rather than the shared 20/min read-ish default: a
    // build spends unbounded capital and rewrites a shared inline array.
    const rateLimit = checkRateLimit(`sector-build:${auth.user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, buildCapacitySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;

    // A preview only prices the order and writes nothing, so quotes stay
    // available while a turn settles. mothball/reactivate/resize write only
    // mothballed and activeCapacityPercent, which sit outside the turn's
    // frozen physical image: settlement neither reconciles nor writes them, so
    // they commute with an in-flight turn. Build, cancel and financing mutate
    // buildQueue, which settlement reconciles exactly, so those still wait out
    // the turn.
    const isQuote = body.action === "build" && body.preview === true;
    if (
      !isQuote &&
      body.action !== "mothball" &&
      body.action !== "reactivate" &&
      body.action !== "resize"
    ) {
      const turnBusy = await rejectWhileTurnProcessing();
      if (turnBusy) return turnBusy;
    }

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    // Plants gate. Same read shape as setSectorPricing's clearing gate.
    const mode = await getMarketSystemMode();
    if (!isMarketSystemMode(mode) || !marketAtLeast(mode, "plants")) {
      return errorResponse(
        400,
        "Building is switched off in this world right now, so no capacity can be ordered."
      );
    }

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    return await withCorporateOfficerOrCeo(
      db,
      corporation,
      auth.user,
      "operations",
      async (db, corporation, delegated) => {
        const actorCharacterId = delegated
          ? (corporation.corporateOfficers?.operations?.characterId ?? corporation.ceoId)
          : corporation.ceoId;
        if (
          (body.action === "withdraw_financing" || (body.action === "build" && body.financing)) &&
          delegated
        ) {
          return errorResponse(403, "Only the CEO can request or withdraw plant financing.");
        }

        if (corporation.ceoType === "npp" && (body.action === "build" || body.action === "topUp")) {
          return errorResponse(
            403,
            "Resume player control before building capacity for this corporation"
          );
        }

        if (!ObjectId.isValid(sectorId)) {
          return errorResponse(400, "Invalid sector ID");
        }
        const sector = await corporateSectorsCollection(db).findOne({
          _id: new ObjectId(sectorId),
          corporationId: corporation._id,
        });
        if (!sector) {
          return errorResponse(404, "Sector not found");
        }

        if (body.action === "withdraw_financing") {
          const claim = sector.constructionFinancing;
          if (
            !claim ||
            claim.claimId !== body.claimId ||
            claim.borrowerId !== corporation._id.toHexString() ||
            !ObjectId.isValid(claim.bankId) ||
            !ObjectId.isValid(claim.loanId)
          )
            return errorResponse(409, "That construction request changed");
          const result = await rejectConstructionFinance(
            db,
            new ObjectId(claim.bankId),
            new ObjectId(claim.loanId),
            true,
            "Borrower withdrew the construction request"
          );
          return result.ok
            ? NextResponse.json({
                success: true,
                message: "Unfunded construction request withdrawn",
              })
            : errorResponse(409, result.error);
        }

        // ─── place a build order ─────────────────────────────────────────────────
        // The whole build path lives in `placeCapacityBuild` so the bulk command
        // runs every rule, price and audit leg below unchanged, one sector at a time.
        if (body.action === "build") {
          return capacityBuildResponse(
            await placeCapacityBuild(db, {
              corporation,
              sector,
              userId: auth.user.userId,
              actorCharacterId,
              units: body.units,
              preview: body.preview,
              newSite: body.newSite,
              financing: body.financing,
              overrideOperatingReserve: body.overrideOperatingReserve,
            })
          );
        }

        const ctx = await loadCapacityContext(db, corporation, sector);
        const { currentTurn, countryId, queue, now, corpCurrencyCode } = ctx;

        const blocked = capacityChangeBlock(sector, false);
        if (blocked) return errorResponse(blocked.status, blocked.error);

        if (body.action === "retire") {
          return withAtomicEconomicCommand(db, (tx) =>
            retireSectorPlants(tx, corporation, sector, body, currentTurn, now, auth.user.userId)
          );
        }

        // ─── mothball / reactivate / resize ──────────────────────────────────────
        // Capacity settings are command-owned. The turn reads them but never
        // writes them back, so a concurrent turn cannot undo a player's choice.
        if (
          body.action === "mothball" ||
          body.action === "reactivate" ||
          body.action === "resize"
        ) {
          const mothballed = body.action === "mothball";
          const activeCapacityPercent = body.action === "resize" ? body.activePercent : 100;
          const restartedByOwner = sector.mothballed === true && !mothballed;
          if (
            (sector.mothballed === true) === mothballed &&
            (sector.activeCapacityPercent ?? 100) === activeCapacityPercent
          ) {
            return errorResponse(400, "Sector already has these capacity settings.");
          }
          const changed = await corporateSectorsCollection(db).updateOne(
            { _id: sector._id, ...capacityMutationFilter(sector) },
            {
              $set: {
                mothballed,
                activeCapacityPercent,
                updatedAt: now,
                ...(restartedByOwner ? ownerRestartFields(currentTurn) : {}),
              },
            }
          );
          if (changed.matchedCount === 0) {
            return errorResponse(
              409,
              "Sector ownership or listing changed. Refresh and try again."
            );
          }
          void logEconomicAction(db, {
            characterId: actorCharacterId,
            userId: auth.user.userId,
            actionType:
              body.action === "resize"
                ? "resizeSectorCapacity"
                : mothballed
                  ? "mothballSector"
                  : "reactivateSector",
            targetState: sector.stateId,
            turn: currentTurn,
            characterName: corporation.name,
            countryId,
            result: {
              success: true,
              message: `${sector.sectorType} in ${sector.stateId}: ${mothballed ? 0 : activeCapacityPercent}% capacity active`,
            },
          }).catch(() => {});
          return NextResponse.json({
            success: true,
            mothballed,
            activeCapacityPercent,
            message:
              "Capacity settings saved. Production and upkeep adjust next turn. Owned plants and construction orders are unchanged.",
          });
        }

        // ─── cancel an outstanding order ─────────────────────────────────────────
        if (body.action === "cancel") {
          const order = queue[body.orderIndex];
          const claim = sector.constructionFinancing;
          if (body.constructionClaimId || order?.constructionLoanId) {
            if (
              !claim ||
              (body.constructionClaimId && claim.claimId !== body.constructionClaimId) ||
              (order?.constructionLoanId && order.constructionLoanId !== claim.loanId)
            )
              return errorResponse(409, "That financed build claim changed");
            // A persisted pledge remains recoverable if admission of new finance is disabled.
            const cancelled = await cancelFinancedConstruction({
              db,
              enabled: true,
              sectorId: sector._id,
              borrowerId: corporation._id,
              turn: currentTurn,
            });
            if (cancelled.ok) {
              invalidateSectorSnapshotCache(db);
              return NextResponse.json({ success: true, ...cancelled });
            }
            return errorResponse(409, cancelled.error);
          }
          if (!order) {
            return errorResponse(404, "No such build order");
          }
          if (order.escrowRefundTreasuryCountryId) {
            return errorResponse(
              403,
              "Treasury-funded state build orders cannot be cancelled into corporate cash."
            );
          }
          const materialOrder = isMaterialBuildOrder(order);
          if (
            materialOrder
              ? materialOrderDeliveredFraction(order) >= 1
              : order.onlineTurn <= currentTurn
          ) {
            return errorResponse(400, "That build has already been delivered");
          }
          const nextQueue = queue.filter((_, i) => i !== body.orderIndex);
          // Refund only the part still under construction. Material-gated orders
          // refund 100% of remaining unspent escrow plus 75% of undelivered fees.
          const refundAnchor = materialOrder
            ? materialOrderCancelRefundAnchor(order, CAPACITY_BUILD_CANCEL_REFUND)
            : undeliveredCost(order, currentTurn) * CAPACITY_BUILD_CANCEL_REFUND;
          // Units actually cancelled — the not-yet-built remainder. Already-delivered
          // capacity stays in `capitalStock`; only this is undone.
          const cancelledUnits = undeliveredUnits(order, currentTurn);
          const corpFxRate = await getCorpFxRate(db, corporation);
          const refundInCorpCapital = Math.round(
            anchorToCorpLiquidCapital(refundAnchor, corporation, corpFxRate)
          );

          // CAS: the refund below is only paid if THIS request is the one that
          // actually removed the order. A replayed or concurrent cancel of the same
          // index matches nothing and refunds nothing.
          const cancelled = await commitSiteCashMutation(db, {
            corporation,
            chargeLocal: -refundInCorpCapital,
            now,
            record: async (tx) => {
              if (refundAnchor > 0) {
                await emitBuildCapexTx(
                  tx,
                  {
                    corporationId: corporation._id,
                    corporationName: corporation.name,
                    corporationSequentialId: corporation.sequentialId,
                    direction: "refund",
                    amountLocal: Math.abs(refundInCorpCapital),
                    currencyCode: corpCurrencyCode,
                    anchorAmount: refundAnchor,
                    turn: currentTurn,
                    createdAt: now,
                    sectorId: sector._id,
                    sectorType: sector.sectorType,
                    units: cancelledUnits,
                    meta: { orderStartTurn: order.startTurn, orderOnlineTurn: order.onlineTurn },
                  },
                  { atomic: true }
                );
              }
            },
            site: {
              filter: { _id: sector._id, ...queueCasFilter(sector) },
              update: { $set: { buildQueue: nextQueue, updatedAt: now } },
            },
          });
          if (!cancelled)
            return errorResponse(409, "The build queue or treasury changed. Get a new quote.");

          // Shadow-ledger credit leg. Without this the refund is a mint the
          // money-supply reconciler cannot attribute. Post-commit and best-effort:
          // the cash has already moved, so a tx-log failure must not 500 the caller
          // into retrying (which would double-refund) — same discipline as
          // `safeDistributeConversionSpread` and `logEconomicAction` here.

          void logEconomicAction(db, {
            characterId: actorCharacterId,
            userId: auth.user.userId,
            actionType: "cancelCapacityBuild",
            targetState: sector.stateId,
            turn: currentTurn,
            characterName: corporation.name,
            countryId,
            // Negative cost == cash returned to the corp.
            corpCashCostAnchor: -refundAnchor,
            currencyCode: resolveCorpLiquidCurrencyCode(corporation),
            result: {
              success: true,
              message: `Cancelled a ${Math.round(cancelledUnits)}-unit build in ${sector.stateId}`,
            },
          }).catch(() => {});
          invalidateSectorSnapshotCache(db);
          return NextResponse.json({
            success: true,
            refunded: refundInCorpCapital,
            refundFraction: CAPACITY_BUILD_CANCEL_REFUND,
            constructionInProgressAnchor: Math.round(cipTotal(nextQueue, currentTurn)),
          });
        }

        // Top up material escrow on an active material_v1 build order.
        if (body.action === "topUp") {
          const order = queue[body.orderIndex];
          if (!order) {
            return errorResponse(404, "No such build order");
          }
          if (!isMaterialBuildOrder(order)) {
            return errorResponse(400, "Only material-gated build orders accept escrow top-ups");
          }
          if (materialOrderDeliveredFraction(order) >= 1) {
            return errorResponse(400, "That build has already been delivered");
          }
          if (corporation.liquidCapital < body.amountLocal) {
            return errorResponse(
              400,
              insufficientCapitalMessage(
                "Escrow top-up",
                body.amountLocal,
                corporation.liquidCapital,
                resolveCorpLiquidCurrencyCode(corporation)
              )
            );
          }
          const corpFxRate = await getCorpFxRate(db, corporation);
          const addedAnchor = corpLiquidCapitalToAnchor(body.amountLocal, corporation, corpFxRate);
          if (!(addedAnchor > 0)) {
            return errorResponse(400, "Top-up amount must be positive");
          }
          const updatedOrder = topUpMaterialBuildOrder(order, addedAnchor);
          const nextQueue = queue.map((o, i) => (i === body.orderIndex ? updatedOrder : o));
          const toppedUp = await commitSiteCashMutation(db, {
            corporation,
            chargeLocal: body.amountLocal,
            now,
            record: async (tx) => {
              await emitBuildCapexTx(
                tx,
                {
                  corporationId: corporation._id,
                  corporationName: corporation.name,
                  corporationSequentialId: corporation.sequentialId,
                  direction: "build",
                  amountLocal: Math.abs(body.amountLocal),
                  currencyCode: corpCurrencyCode,
                  anchorAmount: addedAnchor,
                  turn: currentTurn,
                  createdAt: now,
                  sectorId: sector._id,
                  sectorType: sector.sectorType,
                  units: 0,
                  meta: { topUp: true, orderIndex: body.orderIndex },
                },
                { atomic: true }
              );
            },
            site: {
              filter: { _id: sector._id, ...queueCasFilter(sector) },
              update: { $set: { buildQueue: nextQueue, updatedAt: now } },
            },
          });
          if (!toppedUp) {
            return errorResponse(
              409,
              "The build queue or treasury changed. Refresh and try again."
            );
          }
          void logEconomicAction(db, {
            characterId: actorCharacterId,
            userId: auth.user.userId,
            actionType: "buildCapacity",
            targetState: sector.stateId,
            turn: currentTurn,
            characterName: corporation.name,
            countryId,
            corpCashCostAnchor: addedAnchor,
            currencyCode: resolveCorpLiquidCurrencyCode(corporation),
            result: {
              success: true,
              message: `Added material escrow to ${sector.sectorType} build order #${body.orderIndex + 1} in ${sector.stateId}`,
              fundsChange: -body.amountLocal,
            },
          }).catch(() => {});
          invalidateSectorSnapshotCache(db);
          return NextResponse.json({
            success: true,
            orderIndex: body.orderIndex,
            addedLocal: body.amountLocal,
            addedAnchor: Math.round(addedAnchor),
            escrowAnchor: Math.round(updatedOrder.escrowAnchor ?? 0),
            awaitingFunding: updatedOrder.awaitingFunding === true,
            constructionInProgressAnchor: Math.round(cipTotal(nextQueue, currentTurn)),
          });
        }

        return errorResponse(400, "Unknown capacity action");
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

/** The optional construction-loan request a single build may carry. */
export type CapacityBuildFinancing = NonNullable<
  Extract<BuildCapacityBody, { action: "build" }>["financing"]
>;

/** Shared per-sector state every capacity action reads before it acts. */
interface CapacityContext {
  gameState: GameState | null;
  currentTurn: number;
  currentYear: number;
  countryId: Corporation["countryId"];
  queue: SectorBuildOrder[];
  now: Date;
  corpCurrencyCode: CurrencyCode;
  eraUnitScale: number;
}

async function loadCapacityContext(
  db: Db,
  corporation: Corporation,
  sector: CorporateSector,
  batchContext?: CapacityBuildBatchContext
): Promise<CapacityContext> {
  const gameState = batchContext
    ? await (batchContext.gameState ??= gameStateCollection(db).findOne({ _id: "current" }))
    : await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;
  const currentYear =
    gameState?.currentYear ??
    STARTING_YEAR + Math.floor((Math.max(1, currentTurn) - 1) / TURNS_PER_YEAR);

  let sectorState: { countryId?: string } | null;
  if (batchContext) {
    let pending = batchContext.stateById.get(sector.stateId);
    if (!pending) {
      pending = statesCollection(db).findOne(
        { _id: sector.stateId },
        { projection: { countryId: 1 } }
      );
      batchContext.stateById.set(sector.stateId, pending);
    }
    sectorState = await pending;
  } else {
    sectorState = await statesCollection(db).findOne(
      { _id: sector.stateId },
      { projection: { countryId: 1 } }
    );
  }
  // No guard on the result: `CorporateSector.countryId` and
  // `Corporation.countryId` are both required, so the chain always resolves,
  // and the sibling `setSectorGrowth` carries no guard either.
  const countryId = sectorState?.countryId ?? sector.countryId ?? corporation.countryId;

  return {
    gameState,
    currentTurn,
    currentYear,
    countryId,
    queue: Array.isArray(sector.buildQueue) ? sector.buildQueue : [],
    now: new Date(),
    // `resolveCorpLiquidCurrencyCode` is optional-typed for null corps; this one
    // is resolved, and the tx log requires a concrete code.
    corpCurrencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
    eraUnitScale: getEraUnitScale(resolvePresetIdFromGameState(gameState)),
  };
}

/**
 * Sector states no capacity change may touch. A financed build is the one
 * action allowed past a reserved construction request, because it is the
 * request being completed.
 */
function capacityChangeBlock(
  sector: CorporateSector,
  financedBuild: boolean
): { status: number; error: string } | null {
  // No state-owned block: the appointed CEO of a National Corporation
  // legitimately manages its capacity. `requireCeo` already proved the caller
  // holds THIS corp's CEO seat, and the sector was fetched constrained to
  // `corporationId: corporation._id`, so a sector nationalized away from a
  // former-private CEO cannot reach this handler.
  if (
    sector.constructionPropertyTransition ||
    ((sector.constructionFinancing?.status === "awaiting_approval" ||
      sector.constructionFinancing?.status === "funding") &&
      !financedBuild)
  )
    return {
      status: 409,
      error: "Finish or withdraw the reserved construction request before changing capacity",
    };
  // A sector under offer must not have its capacity gutted mid-sale: CIP and
  // the build queue feed the valuation a buyer is quoted, and cancelling every
  // order refunds 75% to the seller while delivering a hollowed-out asset.
  if (sector.forSale != null)
    return { status: 400, error: "Unlist this sector before changing its capacity." };
  return null;
}

/** Why a build was refused, so a caller running many builds can react to it. */
export type CapacityBuildFailure =
  | "blocked"
  | "queue_full"
  | "insufficient_cash"
  | "operating_reserve"
  | "concurrent_change"
  | "finance";

export type CapacityBuildOutcome =
  | {
      ok: true;
      status: number;
      /** Exactly the JSON the single-sector route returns. */
      body: Record<string, unknown>;
      /** Cash debited in the corporation's own currency (0 for previews and financed builds). */
      chargedLocal: number;
      /** The sector already holds the most outstanding orders a build may join. */
      queueFull: boolean;
    }
  | {
      ok: false;
      status: number;
      code: CapacityBuildFailure;
      error: string;
      /** Reserve figures for an `operating_reserve` refusal, in local currency. */
      reserve?: OperatingReserveQuote;
    };

function fail(status: number, code: CapacityBuildFailure, error: string): CapacityBuildOutcome {
  return { ok: false, status, code, error };
}

function capacityBuildResponse(outcome: CapacityBuildOutcome) {
  if (outcome.ok) return NextResponse.json(outcome.body, { status: outcome.status });
  return outcome.code === "operating_reserve"
    ? errorResponse(outcome.status, outcome.error, {
        code: "OPERATING_RESERVE_SHORT",
        extra: { ...outcome.reserve },
      })
    : errorResponse(outcome.status, outcome.error);
}

export type { OperatingReserveQuote };
export { loadOperatingReserve };

export interface PlaceCapacityBuildInput {
  /** The resolved corporation. The caller has already authorized the actor to build. */
  corporation: Corporation;
  /** A sector already fetched constrained to `corporationId: corporation._id`. */
  sector: CorporateSector;
  userId: string;
  actorCharacterId?: ObjectId;
  units: number;
  preview?: boolean;
  newSite?: Extract<BuildCapacityBody, { action: "build" }>["newSite"];
  financing?: CapacityBuildFinancing;
  /** Build past the operating reserve; the CEO confirmed it. */
  overrideOperatingReserve?: boolean;
  /** Optional per-request cache and telemetry sink for bulk builds. */
  batchContext?: CapacityBuildBatchContext;
}

/**
 * Price, and unless `preview`, place one capacity build order on one sector.
 *
 * This is the single-sector build path, lifted out of the route so the bulk
 * command can run it once per sector with every rule, price, charge, pool
 * drawdown, ledger leg and audit entry unchanged. Callers own auth, rate
 * limiting, the corp-actions gate, the plants gate and the CEO check.
 */
export async function placeCapacityBuild(
  db: Db,
  input: PlaceCapacityBuildInput
): Promise<CapacityBuildOutcome> {
  const { corporation, sector: sourceSector } = input;
  if (corporation.ceoType === "npp")
    return fail(
      403,
      "blocked",
      "Resume player control before building capacity for this corporation"
    );

  const {
    gameState,
    currentTurn,
    currentYear,
    countryId,
    queue,
    now,
    corpCurrencyCode,
    eraUnitScale,
  } = await loadCapacityContext(db, corporation, sourceSector, input.batchContext);
  const batchContext = input.batchContext;
  const batchConfig = batchContext ? await loadBatchGameConfig(db, batchContext) : undefined;
  const investmentSanction = await checkForeignInvestmentSanctions(db, {
    ownerCountryId: corporation.countryId,
    hostCountryId: countryId,
    currentTurn,
    preset: gameState?.preset,
    year: currentYear,
  });
  if (!investmentSanction.allowed) return fail(403, "blocked", investmentSanction.message);
  const newSite = input.newSite;
  let sector = sourceSector;
  if (newSite) {
    if (input.financing) return fail(400, "finance", "A new strategy site requires a cash build.");
    if (!input.preview && newSite.maximumCostAnchor == null)
      return fail(400, "blocked", "Get a quote for the new site before building.");

    const identity = strategyBuildSiteIdentity(corporation._id, newSite.requestId);
    if (!input.preview) {
      const existing = await corporateSectorsCollection(db).findOne(identity, {
        projection: { _id: 1 },
      });
      if (existing)
        return {
          ok: true,
          status: 200,
          body: { success: true, newSiteId: existing._id.toHexString() },
          chargedLocal: 0,
          queueFull: false,
        };
    }
    const prepared = await prepareStrategyBuildSite(db, {
      identity,
      corporation,
      source: sourceSector,
      strategyId: newSite.strategyId,
      countryId,
      gameState,
      currentTurn,
      currentYear,
      now,
    });
    if (!prepared.site) return fail(400, "blocked", prepared.error);
    sector = prepared.site;
  }
  const buildQueue = newSite ? [] : queue;

  if (sector.sectorType === "retail") {
    const transition = batchContext
      ? batchConfig
      : await gameConfigCollection(db).findOne(
          { _id: "default" },
          {
            projection: {
              retailDemandTransitionStartTurn: 1,
              retailDemandTransitionTurns: 1,
            },
          }
        );
    if (retailCapacityExpansionPaused(transition, currentTurn)) {
      const remaining = retailDemandTransitionTurnsRemaining(transition, currentTurn);
      return fail(
        409,
        "blocked",
        `New Retail capacity is paused while consumer demand is rebalanced (${remaining} turns remaining). Existing stores may still operate, mothball, or cancel builds.`
      );
    }
  }

  const blocked = capacityChangeBlock(sector, !!input.financing);
  if (blocked) return fail(blocked.status, "blocked", blocked.error);

  if (corporation.countryId !== countryId) {
    const sanctionsVerdict = await checkInvestmentSanctions(db, {
      originCountryId: corporation.countryId,
      targetCountryId: countryId,
      currentTurn,
      currentYear,
      preset: resolvePresetIdFromGameState(gameState),
    });
    if (sanctionsVerdict.blocked) {
      return fail(403, "blocked", sanctionsVerdict.message);
    }
  }

  const succeed = (
    status: number,
    body: Record<string, unknown>,
    chargedLocal = 0
  ): CapacityBuildOutcome => ({
    ok: true,
    status,
    body,
    chargedLocal,
    queueFull: buildQueue.length >= MAX_OUTSTANDING_BUILD_ORDERS,
  });

  const { units, preview } = input;
  // Whole plants: an order is a whole number of plants and delivers them whole.
  const wholePlants = batchContext
    ? resolveWholePlantsOn(batchConfig?.wholePlantsStage)
    : await loadWholePlantsOn(db);
  const plantUnits = plantSizeForSector(sector);
  if (wholePlants && !isWholePlantOrder(units, plantUnits))
    return fail(
      400,
      "blocked",
      `Plants are built whole. Order a multiple of ${plantUnits} units (one plant each).`
    );
  const primeRate = await resolveCountryPrimeRate(db, countryId);
  // Dominance multiplier: fetched the same way setSectorGrowth does, so a
  // dominant sector pays the same premium to build as it does to grow.
  const [marketSharePct, nationalMarketSharePct, competitorCount] = await Promise.all([
    isStrategyBuildSite(sector)
      ? fetchAttackerDefenderShares(db, sector, corporation, corporation._id).then(
          ({ attackerSharePercent }) => attackerSharePercent
        )
      : fetchSectorMarketSharePercent(db, sector, corporation),
    fetchCorporationNationalSectorSharePercent(db, {
      corporationId: corporation._id,
      countryId,
      sectorType: sector.sectorType,
    }),
    fetchSectorCompetitorCount(db, sector, corporation._id),
  ]);
  // How contested the cell is, which scales that dominance toll. Resolved
  // here AND in the sector-detail quote from the same helper, so the price the
  // dialog shows is the price this command charges.
  // A market the buyers want far more of than anyone delivers is not dominated
  // by its first seller: measure share against max(supply, funded demand).
  const buildSupply = getEffectiveStrategyRates(
    sector.sectorType,
    sector.strategyId ?? "standard",
    sector.transitionFromStrategyId,
    sector.transitionStartTurn,
    currentTurn
  ).supply;
  const fundedBook = batchContext
    ? await (batchContext.fundedBook ??= loadFundedBuildDemand(db, gameState))
    : await loadFundedBuildDemand(db);
  const shareCoverage = shareCoverages(fundedBook?.rows(buildSupply, sector.stateId, countryId));
  const ceoAcumen = corporation.ceoId
    ? batchContext
      ? await (batchContext.ceoAcumen ??= charactersCollection(db)
          .findOne({ _id: corporation.ceoId }, { projection: { "stats.businessAcumen": 1 } })
          .then((doc) => doc?.stats?.businessAcumen ?? NEUTRAL_STAT))
      : ((
          await charactersCollection(db).findOne(
            { _id: corporation.ceoId },
            { projection: { "stats.businessAcumen": 1 } }
          )
        )?.stats?.businessAcumen ?? NEUTRAL_STAT)
    : NEUTRAL_STAT;
  // Host price level: the sector's OWN state's cost-of-living index, so where
  // you build changes what it costs. Absent metrics ⇒ neutral 1.0 (see
  // `hostBuildPriceIndex`).
  let hostMetrics: { economic?: { costOfLiving?: { value?: number } } } | null;
  if (batchContext) {
    let pending = batchContext.hostMetricsByState.get(sector.stateId);
    if (!pending) {
      pending = macroMetricsCollection(db).findOne(
        { _id: sector.stateId },
        { projection: { "economic.costOfLiving": 1 } }
      );
      batchContext.hostMetricsByState.set(sector.stateId, pending);
    }
    hostMetrics = await pending;
  } else {
    hostMetrics = await macroMetricsCollection(db).findOne(
      { _id: sector.stateId },
      { projection: { "economic.costOfLiving": 1 } }
    );
  }
  const hostCostOfLivingIndex = hostMetrics?.economic?.costOfLiving?.value ?? null;
  // Tech-tree growth-cost reduction, re-homed onto the build price (it bought
  // nothing under plants, where the growth slider is vestigial). Scoped to the
  // corp's primary type exactly as `expandSector` scopes its own discount.
  const techView = {
    type: corporation.type,
    unlockedTechNodeIds: corporation.unlockedTechNodeIds,
    techDecadeLane: corporation.techDecadeLane,
  };
  const legacyTech = batchContext
    ? resolveLegacyTechContext({
        startingYear: gameState?.startingYear ?? STARTING_YEAR,
        mode: resolveLegacyTechMode(batchConfig?.legacyTechMode),
      })
    : await loadLegacyTechContext(db);
  const techBuildEffects = getSectorTechEffects(techView, sector.sectorType, legacyTech);
  const techBuildCostMultiplier = techBuildEffects?.growthCostMultiplier ?? 1;
  const techDominanceShield = techBuildEffects
    ? upkeptDominanceShield(
        techView,
        sector.sectorType,
        currentYear,
        batchContext
          ? resolveBatchStrengthUpkeepStage(batchConfig)
          : await loadStrengthUpkeepStage(db),
        legacyTech
      )
    : 0;

  // Commodity-level toll: what this firm could make of each commodity the
  // sector produces (owned plus queued plus THIS order) over world demand.
  const commodityDominanceCtx = await loadCommodityDominanceContext(db, {
    corporation,
    sector,
    newSite: newSite ? sector : undefined,
    turn: currentTurn,
    currentYear,
  });
  const commodityDominance = commodityDominanceCtx
    ? commodityDominanceFor(commodityDominanceCtx, units)
    : null;

  const [buildPriceScale, capexLiveBom] = batchContext
    ? await Promise.all([
        Promise.resolve(resolvePlantBuildPriceScale(batchConfig?.plantBuildPriceScale)),
        loadBatchCapexCommodityPrices(db, batchContext).then((commodityPrices) =>
          loadCapexLiveBomContext(db, {
            currentTurn,
            eraUnitScale,
            countryId,
            gameConfig: toCapexLiveBomConfig(batchConfig),
            commodityPrices,
          })
        ),
      ])
    : await Promise.all([
        loadPlantBuildPriceScale(db),
        loadCapexLiveBomContext(db, {
          currentTurn,
          eraUnitScale,
          countryId,
        }),
      ]);
  const liveBomPriceIndex = capexLiveBom.liveBomPriceIndexOf(sector.sectorType);

  // Measure the largest incumbent's local share in this (state, sector) cell
  // so non-dominant challengers receive the challenger build-cost discount.
  const localCellSectors = await corporateSectorsCollection(db)
    .find(
      { stateId: sector.stateId, sectorType: sector.sectorType },
      { projection: { corporationId: 1, realizedRevenue: 1, revenue: 1 } }
    )
    .toArray();
  let localCellTotalRev = 0;
  const localRevByCorp = new Map<string, number>();
  for (const row of localCellSectors) {
    const rev =
      typeof row.realizedRevenue === "number" && row.realizedRevenue > 0
        ? row.realizedRevenue
        : typeof row.revenue === "number" && row.revenue > 0
          ? row.revenue
          : 0;
    if (!(rev > 0)) continue;
    localCellTotalRev += rev;
    const cid = row.corporationId.toString();
    localRevByCorp.set(cid, (localRevByCorp.get(cid) ?? 0) + rev);
  }
  let leaderLocalSharePercent = 0;
  if (localCellTotalRev > 0) {
    for (const rev of localRevByCorp.values()) {
      const pct = (rev / localCellTotalRev) * 100;
      if (pct > leaderLocalSharePercent) leaderLocalSharePercent = pct;
    }
  }

  const cost = computeBuildCost({
    sectorType: sector.sectorType,
    units,
    // Price capacity at the product this sector actually makes, not the sector-type default, which would misapply the rare-earth subsidy.
    strategyId: sector.strategyId ?? null,
    year: currentYear,
    preset: resolvePresetIdFromGameState(gameState),
    eraUnitScale,
    marketSharePercent: demandAdjustedSharePercent(marketSharePct, shareCoverage.local),
    nationalMarketSharePercent: demandAdjustedSharePercent(
      nationalMarketSharePct,
      shareCoverage.national
    ),
    leaderLocalSharePercent,
    competitorCount: competitorCount ?? undefined,
    commodityDominanceRatio: commodityDominance?.ratio ?? 0,
    primeRate,
    acumen: ceoAcumen,
    hostCostOfLivingIndex,
    techGrowthCostMultiplier: techBuildCostMultiplier,
    techDominanceShield,
    buildPriceScale,
    liveBomPriceIndex,
    liveBomShare: capexLiveBom.liveBomShare,
  });
  // Base build time is shortened by tech, then scaled sublinearly by total site
  // build volume so large orders respect the per-site construction throughput cap.
  const baseBuildTurns = techBuildTurns(
    CAPACITY_BUILD_TURNS(sector.sectorType),
    techBuildCostMultiplier
  );
  const buildTurns = pacedBuildTurns({
    baseTurns: baseBuildTurns,
    unitsOrdered: units,
    plantUnits,
    queuedUndeliveredUnits: queuedUndeliveredUnitsTotal(buildQueue, currentTurn),
  });
  const materialInit =
    capexLiveBom.materialCapexEnabled && !input.financing
      ? materialBuildOrderFromCost({
          sectorType: sector.sectorType,
          unitsOrdered: units,
          plantUnits,
          buildTurns,
          cost,
          livePrices: capexLiveBom.livePrices,
          eraUnitScale,
        })
      : null;
  const orderCostAnchor = materialInit ? materialInit.costPaidAnchor : cost.totalAnchor;
  const corpFxRate = batchContext
    ? await (batchContext.corpFxRate ??= getCorpFxRate(db, corporation))
    : await getCorpFxRate(db, corporation);
  const spread = corpToSectorCountrySpread(corporation, countryId, orderCostAnchor);
  const totalCostAnchor = orderCostAnchor + spread.spreadAnchor;
  const totalCostLocal = anchorToCorpLiquidCapital(totalCostAnchor, corporation, corpFxRate);
  const collateralCostLocal = anchorToCorpLiquidCapital(cost.totalAnchor, corporation, corpFxRate);
  if (
    ![
      orderCostAnchor,
      totalCostAnchor,
      cost.totalAnchor,
      totalCostLocal,
      collateralCostLocal,
    ].every(Number.isFinite)
  )
    return fail(400, "blocked", "Order size exceeds computable build cost.");
  if (newSite?.maximumCostAnchor != null && totalCostAnchor > newSite.maximumCostAnchor) {
    return fail(409, "concurrent_change", "The build price changed. Get a new quote.");
  }
  const corpCapitalAnchor = corpLiquidCapitalToAnchor(
    corporation.liquidCapital,
    corporation,
    corpFxRate
  );
  // Management cohort (never an id) so the balance funnel can split player
  // and NPP capacity decisions without identifying anyone.
  const cohort = classifyCorporationManagement({
    ceoType: corporation.ceoType ?? null,
    ceoVacant: corporation.ceoVacant,
    countryOwnerId: corporation.countryOwnerId ?? null,
    ownershipState: corporation.ownershipState ?? null,
    userId: corporation.userId?.toString() ?? null,
  });
  const observe = (
    stage: "quote" | "order",
    outcome: "quoted" | "placed" | "queue_full" | "insufficient_cash" | "concurrent_change"
  ) => {
    const observation = {
      actor: "player" as const,
      cohort,
      stage,
      outcome,
      marketSharePct,
      competitorCount: competitorCount ?? 0,
      rawDominanceMultiplier: Math.max(
        getDominanceGrowthCostMultiplier(marketSharePct),
        getNationalDominanceGrowthCostMultiplier(nationalMarketSharePct)
      ),
      dominanceDensityFactor: dominanceDensityFactor(competitorCount),
      dominanceMultiplier: cost.dominanceMultiplier,
      unitPriceAnchor: cost.unitPriceAnchor,
      cashHeadroomAnchor: corpCapitalAnchor - totalCostAnchor,
      requestedUnits: units,
    };
    if (batchContext) {
      batchContext.decisionTurn = currentTurn;
      batchContext.decisionObservations.push(observation);
      return Promise.resolve();
    }
    return recordCapacityDecisionBestEffort(db, currentTurn, observation);
  };

  // Operating reserve: a build may not leave less than a few turns of the
  // plants' running bills unless the CEO confirms it. A financed build is held
  // to it for the part the lender does not fund: that part still comes out of
  // the running cash.
  const reserveInputs = batchContext
    ? await (batchContext.operatingReserve ??= loadOperatingReserve(
        db,
        corporation._id,
        currentTurn,
        resolveBatchReserveTurns(batchConfig)
      ))
    : await loadOperatingReserve(db, corporation._id, currentTurn);
  const cashPortionAnchor = input.financing
    ? Math.max(
        0,
        totalCostAnchor -
          corpLiquidCapitalToAnchor(input.financing.principal, corporation, corpFxRate)
      )
    : totalCostAnchor;
  const reserveCheck = reserveInputs
    ? operatingReserveCheck({
        cash: corpCapitalAnchor,
        cost: cashPortionAnchor,
        billsPerTurn: reserveInputs.billsPerTurnAnchor,
        turns: reserveInputs.turns,
      })
    : null;
  const reserveQuote: OperatingReserveQuote | null =
    reserveInputs && reserveCheck
      ? {
          reserveTurns: reserveInputs.turns,
          operatingReserveLocal: Math.round(
            anchorToCorpLiquidCapital(reserveCheck.reserve, corporation, corpFxRate)
          ),
          maxAffordableLocal: Math.floor(
            anchorToCorpLiquidCapital(reserveCheck.maxAffordable, corporation, corpFxRate)
          ),
        }
      : null;

  if (preview) {
    void observe("quote", "quoted");
    return succeed(200, {
      ...(reserveQuote ? { ...reserveQuote, belowOperatingReserve: !reserveCheck!.ok } : {}),
      ...(reserveInputs
        ? {
            runningBillsLocal: Math.round(
              anchorToCorpLiquidCapital(reserveInputs.billsPerTurnAnchor, corporation, corpFxRate)
            ),
            runRevenueLocal: Math.round(
              anchorToCorpLiquidCapital(reserveInputs.revenuePerTurnAnchor, corporation, corpFxRate)
            ),
          }
        : {}),
      success: true,
      preview: true,
      units,
      costAnchor: Math.round(orderCostAnchor),
      totalCostAnchor,
      affordable: corpCapitalAnchor >= totalCostAnchor,
      totalCostLocal,
      collateralCostLocal,
      currency: corpCurrencyCode,
      unitPriceAnchor: Math.round(cost.unitPriceAnchor * 100) / 100,
      dominanceMultiplier: Math.round(cost.dominanceMultiplier * 1000) / 1000,
      commodityDominanceMultiplier: Math.round(cost.commodityDominanceMultiplier * 1000) / 1000,
      commodityDominanceRatio: Math.round((commodityDominance?.ratio ?? 0) * 1000) / 1000,
      rateMultiplier: Math.round(cost.rateMultiplier * 1000) / 1000,
      acumenMultiplier: Math.round(cost.acumenMultiplier * 1000) / 1000,
      techMultiplier: Math.round(cost.techMultiplier * 1000) / 1000,
      hostPriceMultiplier: Math.round(cost.hostPriceMultiplier * 1000) / 1000,
      liveBomMultiplier: Math.round(cost.liveBomMultiplier * 1000) / 1000,
      materialCostAnchor: Math.round(
        materialInit ? materialInit.quotedLiveBomCostAnchor : cost.materialCostAnchor
      ),
      nonMaterialFeesAnchor: Math.round(cost.nonMaterialFeesAnchor),
      ...(materialInit
        ? {
            materialCapexEnabled: true,
            escrowAnchor: Math.round(materialInit.initialEscrowAnchor),
            escrowBufferAnchor: Math.round(materialInit.escrowBufferAnchor),
            escrowBufferRate: CAPEX_ESCROW_BUFFER_RATE,
          }
        : {}),
      buildTurns,
      onlineTurn: currentTurn + buildTurns,
    });
  }

  const order: SectorBuildOrder = {
    unitsOrdered: units,
    // Freeze the strategy this order was priced at. `cost` above was computed
    // from the same value, so the two can never drift apart.
    strategyId: sector.strategyId ?? null,
    // The FX spread is a transaction fee, not construction spend: it is not
    // refundable capital, so it stays out of the order's paid cost (and out
    // of CIP and the cancellation refund base).
    costPaidAnchor: orderCostAnchor,
    materialBudgetAnchor: materialInit
      ? materialInit.materialBudgetAnchor
      : cost.materialCostAnchor,
    startTurn: currentTurn,
    onlineTurn: currentTurn + buildTurns,
    // Deliver the capacity a slice per turn across the build window rather than
    // as one lump on `onlineTurn`. See `buildDelivery.ts`. Only orders placed
    // through this path ramp; legacy in-flight orders keep all-at-once landing.
    smooth: true,
    deliveryBaseFraction: 0,
    ...(wholePlants ? { plantUnits } : {}),
    ...(materialInit ? toMaterialBuildOrderFields(materialInit) : {}),
  };
  if (input.financing) {
    if (reserveCheck && reserveQuote && !reserveCheck.ok && !input.overrideOperatingReserve) {
      return {
        ok: false,
        status: 409,
        code: "operating_reserve",
        error: operatingReserveMessage({
          costLocal: anchorToCorpLiquidCapital(cashPortionAnchor, corporation, corpFxRate),
          cashLocal: corporation.liquidCapital,
          reserveLocal: reserveQuote.operatingReserveLocal,
          maxAffordableLocal: reserveQuote.maxAffordableLocal,
          turns: reserveQuote.reserveTurns,
          currencyCode: resolveCorpLiquidCurrencyCode(corporation),
        }),
        reserve: reserveQuote,
      };
    }
    const policy = await loadBankingPolicy(db);
    if (!policy.constructionFinance)
      return fail(400, "finance", "Construction finance is not enabled");
    const finance = await requestConstructionFinance({
      db,
      enabled: true,
      sector,
      corporation,
      bankId: new ObjectId(input.financing.bankId),
      requestId: input.financing.requestId,
      principal: input.financing.principal,
      termTurns: input.financing.termTurns,
      maximumCostLocal: input.financing.maximumCostLocal,
      maximumRatePercent: input.financing.maximumRatePercent,
      constructionCostLocal: totalCostLocal,
      collateralCostLocal,
      order,
      buildContext: {
        destinationCurrency: currencyForCountry(countryId),
      },
    });
    if (!finance.ok) return fail(409, "finance", finance.error);
    void observe("order", "placed");
    return succeed(200, {
      success: true,
      financed: true,
      ...finance,
      message: finance.pending
        ? "Construction is awaiting the lender's approval. Capacity will be queued after cash is funded."
        : "Construction funded and queued. The sector remains pledged until secured principal is paid.",
    });
  }

  if (buildQueue.length >= MAX_OUTSTANDING_BUILD_ORDERS) {
    void observe("order", "queue_full");
    return fail(
      400,
      "queue_full",
      `This sector already has ${MAX_OUTSTANDING_BUILD_ORDERS} builds under way. Wait for one to finish or cancel it.`
    );
  }

  // Cross-currency friction, mirroring expandSector: a corp building in a
  // different-currency country pays the reduced sector FX spread on top.
  if (corpCapitalAnchor < totalCostAnchor) {
    void observe("order", "insufficient_cash");
    return fail(
      400,
      "insufficient_cash",
      insufficientCapitalMessage(
        "This build",
        totalCostLocal,
        corporation.liquidCapital,
        resolveCorpLiquidCurrencyCode(corporation)
      )
    );
  }

  if (reserveCheck && reserveQuote && !reserveCheck.ok && !input.overrideOperatingReserve) {
    return {
      ok: false,
      status: 409,
      code: "operating_reserve",
      error: operatingReserveMessage({
        costLocal: totalCostLocal,
        cashLocal: corporation.liquidCapital,
        reserveLocal: reserveQuote.operatingReserveLocal,
        maxAffordableLocal: reserveQuote.maxAffordableLocal,
        turns: reserveQuote.reserveTurns,
        currencyCode: resolveCorpLiquidCurrencyCode(corporation),
      }),
      reserve: reserveQuote,
    };
  }

  const nextQueue = [...buildQueue, order];

  // Charge FIRST, with the balance condition IN THE FILTER. The JS check
  // above races: two concurrent builds both read the same starting balance,
  // both pass, and both $inc down through zero. `$gte` makes the loser's
  // write match nothing.
  const costInCorpCapital = totalCostLocal;
  const recordPurchase = async (tx: Db) => {
    await emitBuildCapexTx(
      tx,
      {
        corporationId: corporation._id,
        corporationName: corporation.name,
        corporationSequentialId: corporation.sequentialId,
        direction: "build",
        amountLocal: Math.abs(anchorToCorpLiquidCapital(orderCostAnchor, corporation, corpFxRate)),
        currencyCode: corpCurrencyCode,
        anchorAmount: orderCostAnchor,
        turn: currentTurn,
        createdAt: now,
        sectorId: sector._id,
        sectorType: sector.sectorType,
        units,
        meta: { onlineTurn: order.onlineTurn, spreadAnchor: spread.spreadAnchor },
      },
      { atomic: true }
    );
  };
  if (newSite) {
    const placed = await placeStrategyBuildSite(
      db,
      sector,
      order,
      costInCorpCapital,
      recordPurchase,
      corporation
    );
    if (placed === "existing") {
      invalidateSectorSnapshotCache(db);
      return succeed(200, { success: true, newSiteId: sector._id.toHexString() });
    }
    if (placed === "restricted")
      return fail(
        403,
        "blocked",
        "This country restricts your company from starting operations in this industry."
      );
    if (placed === "insufficient_cash") {
      return fail(409, "insufficient_cash", "Available corporate cash changed. Get a new quote.");
    }
  } else {
    const placed = await commitSiteCashMutation(db, {
      corporation,
      chargeLocal: costInCorpCapital,
      now,
      record: recordPurchase,
      site: {
        filter: { _id: sector._id, ...queueCasFilter(sector) },
        update: { $set: { buildQueue: nextQueue, updatedAt: now } },
      },
    });
    if (!placed)
      return fail(
        409,
        "concurrent_change",
        "The build queue or treasury changed. Get a new quote."
      );
  }

  if (spread.spreadAnchor > 0 && spread.from && spread.to) {
    const feeInCorp = Math.round(
      anchorToCorpLiquidCapital(spread.spreadAnchor, corporation, corpFxRate)
    );
    await safeDistributeConversionSpread(db, feeInCorp, spread.from, spread.to);
  }
  void observe("order", "placed");

  void logEconomicAction(db, {
    characterId: input.actorCharacterId ?? corporation.ceoId,
    userId: input.userId,
    actionType: "buildCapacity",
    targetState: sector.stateId,
    turn: currentTurn,
    characterName: corporation.name,
    countryId,
    corpCashCostAnchor: totalCostAnchor,
    currencyCode: resolveCorpLiquidCurrencyCode(corporation),
    result: {
      success: true,
      message: `Ordered ${Math.round(units)} units of ${sector.sectorType} capacity in ${sector.stateId}`,
      fundsChange: -costInCorpCapital,
    },
  }).catch(() => {});

  invalidateSectorSnapshotCache(db);

  return succeed(
    201,
    {
      success: true,
      units,
      costAnchor: Math.round(orderCostAnchor),
      chargedAnchor: Math.round(totalCostAnchor),
      ...(materialInit
        ? {
            materialCapexEnabled: true,
            escrowAnchor: Math.round(materialInit.initialEscrowAnchor),
          }
        : {}),
      ...(newSite ? { newSiteId: sector._id.toHexString() } : {}),
      onlineTurn: order.onlineTurn,
      constructionInProgressAnchor: Math.round(cipTotal(nextQueue, currentTurn)),
      message: `Build ordered. ${Math.round(units)} units come online in ${buildTurns} turns.`,
    },
    costInCorpCapital
  );
}
