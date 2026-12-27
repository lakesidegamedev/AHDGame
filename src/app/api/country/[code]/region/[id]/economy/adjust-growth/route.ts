import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  calculateDailyGrowthCost,
  GROWTH_ADJUST_COST_PER_PERCENT,
  MAX_GROWTH_RATE,
  MIN_GROWTH_RATE,
  GROWTH_RATE_TURNS_PER_YEAR,
} from "@/lib/constants/corporations";
import { getCountryConfig } from "@/lib/constants/countries";
import { z } from "zod";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencies";
import { fetchSectorMarketSharePercent } from "@/lib/corporations/marketShare";
import { getBankId } from "@/lib/centralBank/helpers";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

const adjustGrowthSchema = z.object({
  sectorId: z.string().min(1, "Sector ID is required"),
  direction: z.enum(["expand", "downsize"]),
});

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/region/[id]/economy/adjust-growth — Expand or downsize the growth rate of a corporate sector
// Auth: requireAuth
// Errors: 400, 401, 404, 429
/**
 * POST /api/country/[code]/region/[id]/economy/adjust-growth
 * Expand (+1% growth) or downsize (-1% growth) a sector.
 * Expand costs capital; downsize returns capital.
 * Cost per 1% = sector.revenue × GROWTH_ADJUST_COST_PER_PERCENT.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/region/[id]/economy/adjust-growth:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;

    const parsed = await parseJsonBody(request, adjustGrowthSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { sectorId, direction } = parsed.data;
    const db = await getDb();

    // Get player's character and corporation
    const character = auth.user.character;
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const corporation = await corporationsCollection(db).findOne(
      {
        ceoId: character._id,
        ceoVacant: { $ne: true },
      },
      { projection: { _id: 1, liquidCapital: 1, countryId: 1, liquidCurrencyCode: 1 } }
    );
    if (!corporation) {
      return errorResponse(400, "You don't own a corporation");
    }

    // Find the sector
    if (!ObjectId.isValid(sectorId)) {
      return errorResponse(400, "Invalid sector ID");
    }

    const sector = await corporateSectorsCollection(db).findOne(
      {
        _id: new ObjectId(sectorId),
        corporationId: corporation._id,
        stateId,
      },
      {
        projection: {
          _id: 1,
          corporationId: 1,
          stateId: 1,
          sectorType: 1,
          countryId: 1,
          revenue: 1,
          realizedRevenue: 1,
          capitalStock: 1,
          plantCount: 1,
          targetGrowthRate: 1,
          currentGrowthCost: 1,
        },
      }
    );
    if (!sector) {
      return errorResponse(404, "Sector not found or not yours");
    }

    // The growth slider is vestigial under plants: the corporation phase sets
    // `targetGrowthRate` and `currentGrowthCost` to 0 for every sector on every
    // plants turn (sectorTurn.ts, inside `if (plantsEnabled)`), because capacity
    // is what moves output there. Without this guard the player is charged
    // `sector.revenue x GROWTH_ADJUST_COST_PER_PERCENT` for a field the very
    // next turn resets — real money for nothing, repeatable. Human growth goes
    // through build orders instead. (The NPP brain still READS
    // targetGrowthRate, but it converts its own judgement into build orders in
    // the same phase; it never pays this charge.)
    if (marketAtLeast(await getMarketSystemModeForDb(db), "plants")) {
      return errorResponse(
        403,
        "Growth is set by building capacity now, not by this slider. Open the sector and use Build Capacity."
      );
    }

    // sector.revenue is stored in the corp's home (liquidCapital) currency
    // since v0.2.6, so the +1% cost and the corp's treasury are already the
    // same currency — compare and charge directly, no ₳ round-trip. (The old
    // anchor conversion divided the ¥ balance by the FX rate and compared it
    // against a yen-magnitude cost, falsely rejecting affordable expansions.)
    const adjustCost = sector.revenue * GROWTH_ADJUST_COST_PER_PERCENT;
    const corpCurrencyCode = resolveCorpLiquidCurrencyCode(corporation);
    const previousGrowthRate = sector.targetGrowthRate ?? 0;
    const newGrowthRate = previousGrowthRate + (direction === "expand" ? 1 : -1);

    if (direction === "expand") {
      if (newGrowthRate > MAX_GROWTH_RATE) {
        return errorResponse(400, `Growth rate cannot exceed ${MAX_GROWTH_RATE}%`);
      }
      if (corporation.liquidCapital < adjustCost) {
        return errorResponse(
          400,
          insufficientCapitalMessage(
            "Expanding",
            adjustCost,
            corporation.liquidCapital,
            corpCurrencyCode
          )
        );
      }
    } else if (newGrowthRate < MIN_GROWTH_RATE) {
      return errorResponse(400, `Growth rate cannot go below ${MIN_GROWTH_RATE}%`);
    }

    // Update sector growth rate and recalculate daily growth cost from per-turn growth basis.
    // Dominance multiplier matches the turn processor so the persisted
    // currentGrowthCost reflects the actual charge for next turn.
    const perTurnGrowthRate = newGrowthRate / GROWTH_RATE_TURNS_PER_YEAR;
    // getBankId: shared-bank members (IE → ECB) have no doc under their own id.
    const centralBank = await centralBanksCollection(db).findOne({ _id: getBankId(countryId) });
    const primeRate =
      centralBank?.primeRate ?? getCountryConfig(countryId).centralBank.defaultPrimeRate;
    const marketSharePct = await fetchSectorMarketSharePercent(db, sector, corporation);
    const newGrowthCost = calculateDailyGrowthCost(
      sector.revenue,
      perTurnGrowthRate,
      primeRate,
      marketSharePct
    );

    // Claim the step on the rate this request read, so parallel clicks cannot
    // each pay or refund against the same starting rate.
    const sectors = corporateSectorsCollection(db);
    const claimed = await sectors.updateOne(
      { _id: sector._id, targetGrowthRate: sector.targetGrowthRate },
      {
        $set: {
          targetGrowthRate: newGrowthRate,
          currentGrowthCost: newGrowthCost,
          updatedAt: new Date(),
        },
      }
    );
    if (claimed.matchedCount === 0) {
      return errorResponse(409, "Growth rate changed. Refresh and try again.");
    }

    const corporations = corporationsCollection(db);
    if (direction === "expand") {
      const debited = await corporations.updateOne(
        { _id: corporation._id, liquidCapital: { $gte: adjustCost } },
        { $inc: { liquidCapital: -adjustCost }, $set: { updatedAt: new Date() } }
      );
      if (debited.matchedCount === 0) {
        await sectors.updateOne(
          { _id: sector._id, targetGrowthRate: newGrowthRate },
          {
            $set: {
              targetGrowthRate: previousGrowthRate,
              currentGrowthCost: sector.currentGrowthCost ?? 0,
              updatedAt: new Date(),
            },
          }
        );
        return errorResponse(
          400,
          insufficientCapitalMessage(
            "Expanding",
            adjustCost,
            corporation.liquidCapital,
            corpCurrencyCode
          )
        );
      }
    } else {
      await corporations.updateOne(
        { _id: corporation._id },
        { $inc: { liquidCapital: adjustCost }, $set: { updatedAt: new Date() } }
      );
    }

    invalidateSectorSnapshotCache(db);

    const verb = direction === "expand" ? "Expanded" : "Downsized";
    const capitalChange = direction === "expand" ? -adjustCost : adjustCost;
    const sym = (corpCurrencyCode && CURRENCY_SYMBOLS[corpCurrencyCode]) || "$";

    return NextResponse.json({
      success: true,
      direction,
      newGrowthRate,
      currentGrowthCost: Math.round(newGrowthCost),
      capitalChange: Math.round(capitalChange),
      message: `${verb} growth to ${newGrowthRate}% (${direction === "expand" ? "-" : "+"}${sym}${Math.round(adjustCost).toLocaleString()})`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
