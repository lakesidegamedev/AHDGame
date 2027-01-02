import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { clampProductionPolicy } from "@/lib/utils/productionPolicy";

import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorPolicySchema as setPolicySchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/policy
 * Set the CEO-directed production policy target for a sector.
 * The active level trends toward this target at 5 points per turn.
 * Available to the CEO or operations officer. No cooldown.
 */
export async function setSectorPolicy(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setSectorPolicy:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setPolicySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { productionPolicy } = parsed.data;
    const db = await getDb();

    return await withAtomicEconomicCommand(db, async (db) => {
      // Resolve corporation + CEO check
      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      return await withCorporateOfficerOrCeo(
        db,
        corporation,
        auth.user,
        "operations",
        async (db, corporation) => {
          // Resolve sector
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

          const clamped = clampProductionPolicy(productionPolicy);

          const changed = await corporateSectorsCollection(db).updateOne(
            { _id: sector._id, corporationId: corporation._id },
            { $set: { productionPolicy: clamped, updatedAt: new Date() } }
          );

          if (changed.matchedCount !== 1)
            return errorResponse(409, "Sector ownership changed. Refresh and try again.");
          return NextResponse.json({ success: true, productionPolicy: clamped });
        }
      );
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
