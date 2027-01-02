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
import { isMarketSystemMode, marketAtLeast, getMarketSystemMode } from "@/lib/market/featureFlag";
import { sitePricingFields, sitePricingSetting } from "@/lib/corporations/rules/companyControls";
import { sitePricingUpdate } from "@/lib/corporations/rules/sitePricing";
import { outputCommodities } from "@/lib/corporations/rules/primaryOutput";
import { PARENT_DIRECTED_PRICING_PROTECTION_TURNS } from "@/lib/constants/sectorStrategyTypes";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorPricingSchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/pricing
 * Set how a site prices its goods and buys its inputs (marketSystemMode >= "clearing").
 * Only the fields sent change. The setting covers every good the site makes.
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

      const [sector, gameState] = await Promise.all([
        corporateSectorsCollection(targetDb).findOne(
          { _id: new ObjectId(sectorId), corporationId: targetCorp._id },
          {
            projection: {
              sectorType: 1,
              strategyId: 1,
              pricingPosture: 1,
              priceFloorMarkup: 1,
              priceHoldTurns: 1,
              inputBuying: 1,
            },
          }
        ),
        directingParentId
          ? gameStateCollection(targetDb).findOne(
              { _id: "current" },
              { projection: { currentTurn: 1 } }
            )
          : Promise.resolve(null),
      ]);
      if (!sector) {
        return errorResponse(404, "Sector not found");
      }

      const setting = {
        ...sitePricingSetting(sector, outputCommodities(sector)[0] ?? ""),
        ...parsed.data,
      };
      const fields = sitePricingFields(setting);
      const currentTurn = gameState?.currentTurn ?? 0;
      const pricingProtectedUntilTurn = directingParentId
        ? currentTurn + PARENT_DIRECTED_PRICING_PROTECTION_TURNS
        : undefined;
      const update = sitePricingUpdate({ ...fields, goodPricing: undefined }, new Date());
      if (directingParentId && pricingProtectedUntilTurn !== undefined)
        update.$set.parentDirectedPricing = {
          byCorporationId: directingParentId,
          byUserId: new ObjectId(auth.user.userId),
          pricingPosture: fields.pricingPosture,
          atTurn: currentTurn,
          untilTurn: pricingProtectedUntilTurn,
        };
      await corporateSectorsCollection(targetDb).updateOne(
        { _id: sector._id, corporationId: targetCorp._id },
        update
      );

      return NextResponse.json({
        success: true,
        setting,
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
