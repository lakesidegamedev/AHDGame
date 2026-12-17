import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { isCorporateOfficer } from "@/lib/corporations/rules/corporateOfficers";
import { quoteSectorRetool } from "./quoteSectorRetool";
import { commitSiteCashMutation } from "@/lib/corporations/siteCashMutation";
import { requireSpendableCorporateCash } from "@/lib/api/corporations/requireSpendableCash";
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";

import {
  STRATEGY_TRANSITION_TURNS,
  STRATEGY_COOLDOWN_TURNS,
  PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS,
} from "@/lib/constants/sectorStrategies";

import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorStrategySchema as setStrategySchema } from "@/lib/api/schemas/corporations";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { distributeConversionSpread } from "@/lib/currency/marketMaker";
import { type CurrencyCode } from "@/lib/constants/currencies";

import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";

import { SHORTAGE_RETOOL_TRANSITION_HEADSTART } from "@/lib/corporations/shortageRetool";

import { retoolRescaleFields } from "@/lib/corporations/retoolRescale";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";

import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { emitSectorRetoolTx } from "@/lib/corporations/sectorRetoolTxLog";

import {
  methodBuildDelayTurns,
  methodTransitionStartTurn,
} from "@/lib/corporations/rules/methodAdoption";

import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/strategy
 * Change operating strategy for a sector. The CEO, or the controlling parent's
 * CEO for an AI-run managed subsidiary (same costs and rules; the change is
 * stamped and shielded from the subsidiary's AI manager).
 * Charges 25% of daily revenue and begins a 12-turn transition. During the
 * funded-market transition window a mismatched sector's first retool is free
 * and skips the cooldown (the transition package's free conversion).
 */
export async function setSectorStrategy(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setSectorStrategy:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setStrategySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { strategyId } = parsed.data;
    const db = await getDb();

    // Resolve corporation + CEO (or directing parent CEO) check
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const cashBlock = requireSpendableCorporateCash(corporation);
    if (cashBlock) return cashBlock;

    if (isCorporateOfficer(corporation, auth.user, "operations")) {
      if (!ObjectId.isValid(sectorId)) return errorResponse(400, "Invalid sector ID");
      return withCorporateOfficerOrCeo(
        db,
        corporation,
        auth.user,
        "operations",
        (db, corporation) =>
          retoolOwnedSector(db, corporation, new ObjectId(sectorId), strategyId, {
            userId: auth.user.userId,
          })
      );
    }

    const authorized = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!authorized.ok) return authorized.response;
    const { directingParentId } = authorized;

    if (!ObjectId.isValid(sectorId)) {
      return errorResponse(400, "Invalid sector ID");
    }
    return await retoolOwnedSector(db, corporation, new ObjectId(sectorId), strategyId, {
      directingParentId,
      userId: auth.user.userId,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Quote and settle a retool after the caller has authorized the company. */
export async function retoolOwnedSector(
  db: Db,
  corporation: Corporation,
  sectorId: ObjectId,
  strategyId: string,
  direction?: { directingParentId?: ObjectId | null; userId: string },
  costLimitAnchor?: number
) {
  const sector = await corporateSectorsCollection(db).findOne({
    _id: sectorId,
    corporationId: corporation._id,
  });

  if (!sector) {
    return errorResponse(404, "Sector not found");
  }

  const pricing = await quoteSectorRetool(db, corporation, sector, strategyId);
  if (!pricing.ok) return errorResponse(pricing.status, pricing.error);
  const {
    quote,
    funded,
    currentTurn,
    currentStrategyId,
    targetStrategy,
    shortageDiscount,
    freeConversion,
    sunsetCostMultiplier,
    corpFxRate,
    liquidCode,
    corpCcy,
    sectorCcy,
  } = pricing;
  if (funded) {
    const busy = await rejectDuringTurn(db);
    if (busy) return busy;
  }
  const totalCostAnchor = quote.retoolCost;
  if (costLimitAnchor !== undefined && totalCostAnchor > costLimitAnchor) {
    return errorResponse(409, "Retooling now costs more than the reviewed quote.");
  }
  const foreignSpreadAnchor = quote.foreignSpread;
  const corpCapitalAnchor = corpLiquidCapitalToAnchor(
    corporation.liquidCapital,
    corporation,
    corpFxRate
  );
  if (corpCapitalAnchor < totalCostAnchor) {
    return errorResponse(
      400,
      insufficientCapitalMessage(
        "Retooling",
        anchorToCorpLiquidCapital(totalCostAnchor, corporation, corpFxRate),
        corporation.liquidCapital,
        resolveCorpLiquidCurrencyCode(corporation)
      ) +
        (sunsetCostMultiplier < 1
          ? " (discounted conversion from a retired method, incl. FX on foreign sector)."
          : " (25% of daily revenue, incl. FX on foreign sector).")
    );
  }

  const retoolCostInCorpCapital = anchorToCorpLiquidCapital(
    totalCostAnchor,
    corporation,
    corpFxRate
  );

  // ─── D9: RPU normalization at the retool boundary ────────────────────────
  // `capitalStock` counts output units/day, and those units are NOT
  // commensurable across production methods. The shared helper rescales
  // stock, in-flight queue, and the calibrated physical-opex anchor so
  // nameplate and `anchor × units` both stay put. Plants-gated: below that
  // tier the stock is production-gating state, not an RPU capacity.
  // Owned units rescale once against the final recipe. The turn converts
  // them to the blended production basis without changing paid capacity.
  const marketMode = await getMarketSystemModeForDb(db);
  const plantsEnabled = marketAtLeast(marketMode, "plants");
  const rescale = retoolRescaleFields({
    sectorType: sector.sectorType,
    fromStrategyId: currentStrategyId,
    toStrategyId: strategyId,
    plantsEnabled,
    capitalStock: sector.capitalStock,
    buildQueue: sector.buildQueue,
    otherOpexPerUnitAnchor: sector.otherOpexPerUnitAnchor,
  });

  // Apply changes atomically
  const changed = await commitSiteCashMutation(db, {
    corporation,
    chargeLocal: retoolCostInCorpCapital,
    now: new Date(),
    record: async (tx) => {
      await emitSectorRetoolTx(
        tx,
        {
          corporationId: corporation._id,
          corporationName: corporation.name ?? "Corporation",
          corporationSequentialId: corporation.sequentialId,
          amountLocal: retoolCostInCorpCapital,
          currencyCode: (liquidCode ?? "USD") as CurrencyCode,
          turn: currentTurn,
          createdAt: new Date(),
          action: "retool",
          sectorId: sector._id,
          sectorType: sector.sectorType,
          fromStrategyId: currentStrategyId,
          toStrategyId: strategyId,
        },
        { atomic: true }
      );
    },
    site: {
      filter: {
        _id: sector._id,
        corporationId: sector.corporationId,
        strategyId: Object.hasOwn(sector, "strategyId") ? sector.strategyId : { $exists: false },
        transitionFromStrategyId: Object.hasOwn(sector, "transitionFromStrategyId")
          ? sector.transitionFromStrategyId
          : { $exists: false },
        capitalStock: Object.hasOwn(sector, "capitalStock")
          ? sector.capitalStock
          : { $exists: false },
        buildQueue: Object.hasOwn(sector, "buildQueue") ? sector.buildQueue : { $exists: false },
        constructionPropertyTransition: { $exists: false },
        producerCapacity: Object.hasOwn(sector, "producerCapacity")
          ? sector.producerCapacity
          : { $exists: false },
      },
      update: {
        $set: {
          strategyId,
          transitionFromStrategyId: currentStrategyId,
          // Shortage destinations get a half-window transition: backdating
          // the start turn makes every consumer of the standard progress
          // formula see the shorter ramp without schema changes.
          // A method with a build time keeps the old one running until built.
          transitionStartTurn: methodTransitionStartTurn({
            currentTurn,
            strategy: targetStrategy,
            headstart: shortageDiscount.qualifies ? SHORTAGE_RETOOL_TRANSITION_HEADSTART : 0,
          }),
          transitionCooldownUntilTurn: currentTurn + STRATEGY_COOLDOWN_TURNS,
          // Persist whether the forward rescale actually ran, so a cancel can
          // decide whether to invert it. The helper records the GATE, not
          // whether a particular leg found something to scale.
          ...rescale,
          ...(freeConversion ? { cutoverConvertedAtTurn: currentTurn } : {}),
          ...(direction?.directingParentId
            ? {
                parentDirectedStrategy: {
                  byCorporationId: direction.directingParentId,
                  byUserId: new ObjectId(direction.userId),
                  strategyId,
                  atTurn: currentTurn,
                  untilTurn: currentTurn + PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS,
                },
              }
            : {}),
          updatedAt: new Date(),
        },
      },
    },
  });
  if (!changed) return errorResponse(409, "The sector or treasury changed. Get a new quote.");

  // Route the foreign-sector FX spread (already added to the debit) to the CB
  // system — reserve → the sector-country CB; revenue → the corp's CB.
  if (foreignSpreadAnchor > 0 && corpCcy && sectorCcy) {
    const feeInCorp = Math.round(
      anchorToCorpLiquidCapital(foreignSpreadAnchor, corporation, corpFxRate)
    );
    await distributeConversionSpread(db, feeInCorp, corpCcy, sectorCcy);
  }

  invalidateSectorSnapshotCache(db);

  return NextResponse.json({
    success: true,
    strategyId,
    strategyName: targetStrategy.name,
    // retoolCost is returned in ₳ so the client can format via
    // formatAmount(retoolCost, corp.liquidCurrencyCode).
    retoolCost: quote.retoolCost,
    spreadPaid: Math.round(foreignSpreadAnchor),
    transitionTurns: shortageDiscount.qualifies
      ? STRATEGY_TRANSITION_TURNS - SHORTAGE_RETOOL_TRANSITION_HEADSTART
      : STRATEGY_TRANSITION_TURNS,
    cooldownTurns: STRATEGY_COOLDOWN_TURNS,
    buildDelayTurns: methodBuildDelayTurns(targetStrategy),
    adoptionSurcharge: quote.downsideCharge,
    freeConversion,
    // Shortage-destination discount metadata (client toast/messaging).
    shortageDiscount: shortageDiscount.qualifies
      ? { resource: shortageDiscount.resource, sd: shortageDiscount.sd }
      : null,
  });
}
