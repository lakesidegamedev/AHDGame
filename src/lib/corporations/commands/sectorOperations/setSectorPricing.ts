import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { isCorporateOfficer } from "@/lib/corporations/rules/corporateOfficers";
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
import { clampPricingPosture } from "@/lib/market/clearing";
import { isMarketSystemMode, marketAtLeast, getMarketSystemMode } from "@/lib/market/featureFlag";
import {
  hasFundedCostPlusReceipt,
  supportsCostPlusPricing,
  validCostPlusBasis,
} from "@/lib/market/costPlusPricing/rules";
import { PARENT_DIRECTED_PRICING_PROTECTION_TURNS } from "@/lib/constants/sectorStrategyTypes";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorPricingSchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/pricing
 * Set the pricing posture for a sector (marketSystemMode >= "clearing").
 * Available to the CEO, operations officer, or the controlling parent's CEO for
 * an AI-run managed subsidiary (stamped and shielded from the subsidiary's AI
 * manager). No cooldown: repricing is a market move, not a construction project.
 */
export async function setSectorPricing(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setSectorPricing:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const mode = await getMarketSystemMode();
    if (!isMarketSystemMode(mode) || !marketAtLeast(mode, "clearing")) {
      return errorResponse(400, "Market clearing is not enabled on this world");
    }

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setSectorPricingSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { pricingPosture, pricingMode, autoPricingStance } = parsed.data;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const applyPricing = async (
      targetDb: Db,
      targetCorp: Corporation,
      directingParentId: ObjectId | null
    ) => {
      if (!ObjectId.isValid(sectorId)) {
        return errorResponse(400, "Invalid sector ID");
      }

      const [config, gameState] = await Promise.all([
        pricingMode === "costPlus"
          ? gameConfigCollection(targetDb).findOne(
              { _id: "default" },
              { projection: { explicitPlantCostsEnabled: 1, producerMarketLiveFromTurn: 1 } }
            )
          : Promise.resolve(null),
        directingParentId
          ? gameStateCollection(targetDb).findOne(
              { _id: "current" },
              { projection: { currentTurn: 1 } }
            )
          : Promise.resolve(null),
      ]);
      const fundedMode = typeof config?.producerMarketLiveFromTurn === "number";
      const costPlusConfigReady = config?.explicitPlantCostsEnabled === true || fundedMode;

      const sector = await corporateSectorsCollection(targetDb).findOne(
        { _id: new ObjectId(sectorId), corporationId: targetCorp._id },
        {
          projection: costPlusConfigReady ? {} : { pricingMode: 0, costPlusCostBasis: 0 },
        }
      );

      if (!sector) {
        return errorResponse(404, "Sector not found");
      }

      if (pricingMode === "costPlus") {
        if (
          !costPlusConfigReady ||
          !marketAtLeast(mode, "plants") ||
          !supportsCostPlusPricing(sector.sectorType)
        ) {
          return errorResponse(400, "Cost-plus pricing is not available for this sector");
        }
        if (
          !validCostPlusBasis(sector.costPlusCostBasis) &&
          !hasFundedCostPlusReceipt(sector.producerSettlement)
        ) {
          return errorResponse(
            400,
            "Cost-plus pricing needs a producing turn with recorded operating costs"
          );
        }
        if (pricingPosture === null) {
          return errorResponse(400, "Choose a markup for cost-plus pricing");
        }
      }

      const clamped = pricingPosture == null ? null : clampPricingPosture(pricingPosture);
      const currentTurn = gameState?.currentTurn ?? 0;
      const pricingProtectedUntilTurn = directingParentId
        ? currentTurn + PARENT_DIRECTED_PRICING_PROTECTION_TURNS
        : undefined;

      await corporateSectorsCollection(targetDb).updateOne(
        { _id: sector._id, corporationId: targetCorp._id },
        {
          $set: {
            pricingPosture: clamped,
            ...(pricingMode !== undefined ? { pricingMode } : {}),
            ...(autoPricingStance !== undefined ? { autoPricingStance } : {}),
            ...(directingParentId && pricingProtectedUntilTurn !== undefined
              ? {
                  parentDirectedPricing: {
                    byCorporationId: directingParentId,
                    byUserId: new ObjectId(auth.user.userId),
                    ...(pricingMode !== undefined ? { pricingMode } : {}),
                    pricingPosture: clamped,
                    atTurn: currentTurn,
                    untilTurn: pricingProtectedUntilTurn,
                  },
                }
              : {}),
            updatedAt: new Date(),
          },
        }
      );

      return NextResponse.json({
        success: true,
        pricingPosture: clamped,
        ...(pricingMode !== undefined ? { pricingMode } : {}),
        ...(autoPricingStance !== undefined ? { autoPricingStance } : {}),
        ...(pricingProtectedUntilTurn !== undefined ? { pricingProtectedUntilTurn } : {}),
      });
    };

    if (isCorporateOfficer(corporation, auth.user, "operations")) {
      return await withCorporateOfficerOrCeo(
        db,
        corporation,
        auth.user,
        "operations",
        (targetDb, targetCorp) => applyPricing(targetDb, targetCorp, null)
      );
    }

    const authorized = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!authorized.ok) return authorized.response;

    return await applyPricing(db, corporation, authorized.directingParentId);
  } catch (error) {
    return handleRouteError(error);
  }
}
