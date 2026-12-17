import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorStockpileSchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/stockpile
 * Update sector stockpiling toggles:
 * - `stockpileUnsold`: store unsold storable output instead of evaporating it.
 * - `runFullToStockpile`: explicit opt-in to run active capacity at 100% even
 *   through gluts or losses to build warehouse stock.
 * CEO only. No cooldown.
 */
export async function setSectorStockpile(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setSectorStockpile:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setSectorStockpileSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { stockpileUnsold: reqStockpile, runFullToStockpile: reqRunFull } = parsed.data;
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

        const sector = await corporateSectorsCollection(db).findOne({
          _id: new ObjectId(sectorId),
          corporationId: corporation._id,
        });

        if (!sector) {
          return errorResponse(404, "Sector not found");
        }

        const runFullToStockpile =
          reqRunFull !== undefined
            ? reqRunFull
            : reqStockpile === false
              ? false
              : sector.runFullToStockpile === true;
        const stockpileUnsold =
          reqStockpile !== undefined
            ? reqStockpile
            : reqRunFull === true
              ? true
              : sector.stockpileUnsold === true;

        const update: Record<string, unknown> = {
          stockpileUnsold,
          updatedAt: new Date(),
        };
        if (reqRunFull !== undefined || reqStockpile === false) {
          update.runFullToStockpile = runFullToStockpile;
        }

        await corporateSectorsCollection(db).updateOne({ _id: sector._id }, { $set: update });

        return NextResponse.json({ success: true, stockpileUnsold, runFullToStockpile });
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
