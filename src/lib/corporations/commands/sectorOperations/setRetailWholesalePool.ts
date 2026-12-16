import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

const retailPoolSchema = z.object({
  sellToRetailPool: z.boolean(),
});

const ELIGIBLE_PRODUCER_TYPES: ReadonlySet<string> = new Set([
  "agriculture",
  "manufacturing",
  "technology",
]);

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/retail-pool
 * Toggles whether a producer sector auto-sells unsold output into the shared
 * retail wholesale pool (cheapest-to-highest) or keeps sales DTC + contracted only.
 */
export async function setRetailWholesalePool(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setRetailWholesalePool:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    if (!ObjectId.isValid(sectorId)) return errorResponse(400, "Invalid sector ID");

    const parsed = await parseJsonBody(request, retailPoolSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const cfg = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { retailV2Enabled: 1 } }
    );
    if (cfg?.retailV2Enabled !== true) {
      return errorResponse(403, "Retail V2 is not enabled in this world");
    }
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const ceoCheck = requireCeo(resolved.corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const sectorsCol = corporateSectorsCollection(db);
    const sector = await sectorsCol.findOne(
      { _id: new ObjectId(sectorId), corporationId: resolved.corporation._id },
      { projection: { sectorType: 1 } }
    );
    if (!sector) return errorResponse(404, "Sector not found");
    if (!ELIGIBLE_PRODUCER_TYPES.has(sector.sectorType)) {
      return errorResponse(400, "Retail wholesale pool toggle applies to retail-good producers");
    }

    await sectorsCol.updateOne(
      { _id: sector._id, corporationId: resolved.corporation._id },
      { $set: { sellToRetailPool: parsed.data.sellToRetailPool, updatedAt: new Date() } }
    );

    return NextResponse.json({
      success: true,
      sellToRetailPool: parsed.data.sellToRetailPool,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
