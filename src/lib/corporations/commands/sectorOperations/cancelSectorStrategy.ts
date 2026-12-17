import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { isCorporateOfficer } from "@/lib/corporations/rules/corporateOfficers";
import { commitSiteCashMutation } from "@/lib/corporations/siteCashMutation";
import { requireSpendableCorporateCash } from "@/lib/api/corporations/requireSpendableCash";
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import type { Corporation, SectorBuildOrder } from "@/lib/db/types/corporation";
import type { CorporationType } from "@/lib/constants/corporations";
import {
  capacityRescaleRatio,
  rescaleBuildQueueForStrategyChange,
} from "@/lib/constants/capacityEconomy";
import { rescaleOtherOpexAnchorForRetool } from "@/lib/corporations/physicalPnl";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import { isAwaitingBuild } from "@/lib/corporations/rules/methodAdoption";
import { STRATEGY_TRANSITION_TURNS, CANCEL_COST_FRACTION } from "@/lib/constants/sectorStrategies";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { rejectWhileTurnProcessing } from "./turnGuard";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  getSectorHostFxRate,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";
import { emitSectorRetoolTx } from "@/lib/corporations/sectorRetoolTxLog";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";

import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/strategy/cancel
 * Cancel an in-progress strategy transition, reversing it back to the original strategy.
 * auth: requireBasicAuth (CEO only)
 * errors: 400 (no transition, already reversing, insufficient funds), 404 (sector not found)
 *
 * Cost scales with progress: progress × 10% × daily revenue.
 * Reversal duration is proportional to elapsed progress.
 * Cannot cancel a reversal already in progress — must complete.
 */
export async function cancelSectorStrategy(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/cancelSectorStrategy:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const turnBusy = await rejectWhileTurnProcessing();
    if (turnBusy) return turnBusy;

    const { id, sectorId } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const cashBlock = requireSpendableCorporateCash(corporation);
    if (cashBlock) return cashBlock;

    const cancel = async (db: Db, corporation: Corporation) => {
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

      // Must have an active transition to cancel
      if (!sector.transitionFromStrategyId || sector.transitionStartTurn == null) {
        return errorResponse(400, "No transition in progress to cancel");
      }

      // Cannot cancel a reversal — must complete before changing strategy again
      if (sector.isReversing) {
        return errorResponse(
          400,
          "Already reversing. Reversal must complete before changing strategy again."
        );
      }

      const gameState = await gameStateCollection(db).findOne({ _id: "current" });
      const currentTurn = gameState?.currentTurn ?? 0;

      const elapsed = currentTurn - sector.transitionStartTurn;
      const progress = Math.min(1, Math.max(0, elapsed / STRATEGY_TRANSITION_TURNS));

      // Cost scales with how far into the transition we are — more progress = more to unwind.
      // sector.revenue is stored in the sector's HOST-state currency; normalize to
      // ₳ at the host rate. corpFxRate re-denominates on the liquidCapital $inc.
      const corpFxRate = await getCorpFxRate(db, corporation);
      const sectorHostRate = await getSectorHostFxRate(db, sector, corporation);
      const cancelCostAnchor = Math.round(
        progress *
          CANCEL_COST_FRACTION *
          readCorpEconomicAnchor(
            sector.revenue,
            resolveSectorHostCurrencyCode(sector, corporation),
            sectorHostRate
          )
      );
      const corpCapitalAnchor = corpLiquidCapitalToAnchor(
        corporation.liquidCapital,
        corporation,
        corpFxRate
      );
      if (corpCapitalAnchor < cancelCostAnchor) {
        return errorResponse(
          400,
          insufficientCapitalMessage(
            "Cancellation",
            anchorToCorpLiquidCapital(cancelCostAnchor, corporation, corpFxRate),
            corporation.liquidCapital,
            resolveCorpLiquidCurrencyCode(corporation)
          ) + ` (${Math.round(progress * 100)}% progress × 10% of daily revenue).`
        );
      }
      const cancelCostInCorpCapital = anchorToCorpLiquidCapital(
        cancelCostAnchor,
        corporation,
        corpFxRate
      );

      // Compute reversed transition fields:
      // Swap strategyId ↔ transitionFromStrategyId so the existing interpolation runs
      // in the opposite direction toward the original strategy.
      // Back-calculate transitionStartTurn so progress picks up at the same interpolation
      // point but now running backward.
      const reversalTurns = Math.max(1, Math.round(progress * STRATEGY_TRANSITION_TURNS));
      // Elapsed at cancel moment in the reversed transition = STRATEGY_TRANSITION_TURNS - reversalTurns
      // A sector still waiting for its build never left the original method, so
      // the reversal is complete at once.
      const newTransitionStartTurn = isAwaitingBuild({
        currentTurn,
        transitionStartTurn: sector.transitionStartTurn,
      })
        ? currentTurn - STRATEGY_TRANSITION_TURNS
        : currentTurn - (STRATEGY_TRANSITION_TURNS - reversalTurns);

      const newStrategyId = sector.transitionFromStrategyId; // the original strategy (destination of reversal)
      const newTransitionFromStrategyId = sector.strategyId; // what we were transitioning toward

      // The same RPU normalization `setSectorStrategy` applies, run in the
      // opposite direction. The stock was rescaled to the DESTINATION's mix when the
      // transition was committed; cancelling makes the original strategy the
      // destination again, so rescale from `sector.strategyId` to `newStrategyId`.
      // Composing the two changes returns the sector to exactly its pre-retool
      // capacity: changing your mind must not mint or burn capacity.
      //
      // PLANTS-GATED for the same reason as `setSectorStrategy`: below plants
      // `capitalStock` is production-gating state with a different meaning, and
      // rescaling it would move live output.
      //
      // The gate is the FLAG the retool persisted, not this request's mode. A retool
      // committed under capital mode and cancelled after a flip to plants would
      // otherwise apply the inverse ratio to a stock that was never scaled forward,
      // minting or burning the full RPU ratio. The mode is still required: a flip
      // the OTHER way must not write plants-basis capacity onto a capital row. Only
      // when both agree is the inverse both owed and safe. A legacy row with no flag
      // predates plants and was never rescaled, so it reads false.
      const marketMode = await getMarketSystemModeForDb(db);
      const plantsEnabled =
        marketAtLeast(marketMode, "plants") && sector.retoolRescaleApplied === true;
      const cancelRescaleRatio = capacityRescaleRatio(
        sector.sectorType as CorporationType,
        newTransitionFromStrategyId,
        newStrategyId
      );
      const rescaledCapitalStock =
        plantsEnabled &&
        typeof sector.capitalStock === "number" &&
        Number.isFinite(sector.capitalStock)
          ? sector.capitalStock * cancelRescaleRatio
          : null;
      const rescaledBuildQueue: SectorBuildOrder[] | null =
        plantsEnabled && Array.isArray(sector.buildQueue) && sector.buildQueue.length > 0
          ? rescaleBuildQueueForStrategyChange(sector.buildQueue, cancelRescaleRatio)
          : null;
      // P3.5: invert the retool's other-opex anchor rescale for the same reason,
      // on the same gate. `capacityRescaleRatio` composed with its reverse is the
      // identity, so a retool-then-cancel round trip returns the sector to its
      // original ₳-per-unit residual exactly.
      const rescaledCancelOtherOpexAnchor = plantsEnabled
        ? rescaleOtherOpexAnchorForRetool(sector.otherOpexPerUnitAnchor, cancelRescaleRatio)
        : null;

      const changed = await commitSiteCashMutation(db, {
        corporation,
        chargeLocal: cancelCostInCorpCapital,
        now: new Date(),
        record: async (tx) => {
          await emitSectorRetoolTx(
            tx,
            {
              corporationId: corporation._id,
              corporationName: corporation.name ?? "Corporation",
              corporationSequentialId: corporation.sequentialId,
              amountLocal: cancelCostInCorpCapital,
              currencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
              turn: currentTurn,
              createdAt: new Date(),
              action: "cancel_retool",
              sectorId: sector._id,
              sectorType: sector.sectorType,
              fromStrategyId: sector.strategyId,
              toStrategyId: newStrategyId,
            },
            { atomic: true }
          );
        },
        site: {
          filter: {
            _id: sector._id,
            corporationId: sector.corporationId,
            strategyId: Object.hasOwn(sector, "strategyId")
              ? sector.strategyId
              : { $exists: false },
            transitionFromStrategyId: Object.hasOwn(sector, "transitionFromStrategyId")
              ? sector.transitionFromStrategyId
              : { $exists: false },
            capitalStock: Object.hasOwn(sector, "capitalStock")
              ? sector.capitalStock
              : { $exists: false },
            buildQueue: Object.hasOwn(sector, "buildQueue")
              ? sector.buildQueue
              : { $exists: false },
            constructionPropertyTransition: { $exists: false },
            producerCapacity: Object.hasOwn(sector, "producerCapacity")
              ? sector.producerCapacity
              : { $exists: false },
          },
          update: {
            $set: {
              strategyId: newStrategyId,
              transitionFromStrategyId: newTransitionFromStrategyId,
              transitionStartTurn: newTransitionStartTurn,
              isReversing: true,
              ...(rescaledCapitalStock != null ? { capitalStock: rescaledCapitalStock } : {}),
              ...(rescaledCapitalStock != null
                ? seedPlantLedger({ ...sector, strategyId: newStrategyId }, rescaledCapitalStock)
                : {}),
              ...(rescaledBuildQueue != null ? { buildQueue: rescaledBuildQueue } : {}),
              ...(rescaledCancelOtherOpexAnchor != null
                ? { otherOpexPerUnitAnchor: rescaledCancelOtherOpexAnchor }
                : {}),
              updatedAt: new Date(),
            },
          },
        },
      });
      if (!changed) return errorResponse(409, "The sector or treasury changed. Get a new quote.");
      invalidateSectorSnapshotCache(db);

      return NextResponse.json({
        success: true,
        // cancelCost is returned in ₳; clients pair with corp.liquidCurrencyCode
        // to render via formatAmount(cancelCost, liquidCurrencyCode).
        cancelCost: cancelCostAnchor,
        reversalTurns,
        newStrategyId,
      });
    };

    if (isCorporateOfficer(corporation, auth.user, "operations")) {
      return withCorporateOfficerOrCeo(db, corporation, auth.user, "operations", cancel);
    }
    const authorized = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!authorized.ok) return authorized.response;

    return await cancel(db, corporation);
  } catch (error) {
    return handleRouteError(error);
  }
}
