import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { clampPricingPosture } from "@/lib/market/clearing";
import { isMarketSystemMode, marketAtLeast, getMarketSystemMode } from "@/lib/market/featureFlag";
import {
  hasFundedCostPlusReceipt,
  supportsCostPlusPricing,
  validCostPlusBasis,
} from "@/lib/market/costPlusPricing/rules";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorPricingSchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/pricing
 * Set the CEO's pricing posture for a sector (marketSystemMode >= "clearing").
 * Posture is the posted price relative to market, −20%…+20%; null reverts to
 * automatic positioning. Available to the CEO or operations officer. No cooldown — repricing is a market move,
 * not a construction project.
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

    return await withCorporateOfficerOrCeo(
      db,
      corporation,
      auth.user,
      "operations",
      async (db, corporation) => {
        if (!ObjectId.isValid(sectorId)) {
          return errorResponse(400, "Invalid sector ID");
        }

        const config =
          pricingMode === "costPlus"
            ? await gameConfigCollection(db).findOne(
                { _id: "default" },
                { projection: { explicitPlantCostsEnabled: 1, producerMarketLiveFromTurn: 1 } }
              )
            : null;
        const fundedMode = typeof config?.producerMarketLiveFromTurn === "number";
        const costPlusConfigReady = config?.explicitPlantCostsEnabled === true || fundedMode;

        const sector = await corporateSectorsCollection(db).findOne(
          { _id: new ObjectId(sectorId), corporationId: corporation._id },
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

        await corporateSectorsCollection(db).updateOne(
          { _id: sector._id, corporationId: corporation._id },
          {
            $set: {
              pricingPosture: clamped,
              ...(pricingMode !== undefined ? { pricingMode } : {}),
              ...(autoPricingStance !== undefined ? { autoPricingStance } : {}),
              updatedAt: new Date(),
            },
          }
        );

        return NextResponse.json({
          success: true,
          pricingPosture: clamped,
          ...(pricingMode !== undefined ? { pricingMode } : {}),
          ...(autoPricingStance !== undefined ? { autoPricingStance } : {}),
        });
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
