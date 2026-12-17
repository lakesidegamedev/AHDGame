import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { clampWageLevel } from "@/lib/labour/laborCost";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { setSectorWageLevelSchema } from "@/lib/api/schemas/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/[sectorId]/wage
 * Set the CEO-directed wage level for a sector.
 * 1.0 is the profit-invariant baseline; lower cuts wages, higher pays up.
 * Available to the CEO or operations officer.
 */
export async function setSectorWageLevel(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    // Gate: the wage lever only exists when the labour system is on.

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/setSectorWageLevel:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setSectorWageLevelSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { wageLevel } = parsed.data;
    const db = await getDb();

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

        const clamped = clampWageLevel(wageLevel);

        await corporateSectorsCollection(db).updateOne(
          { _id: sector._id, corporationId: corporation._id },
          { $set: { wageLevel: clamped, updatedAt: new Date() } }
        );

        return NextResponse.json({ success: true, wageLevel: clamped });
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
