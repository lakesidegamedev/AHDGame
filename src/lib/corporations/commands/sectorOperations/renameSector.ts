import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { setSectorDisplayNameSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

export async function renameSector(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/renameSector:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, setSectorDisplayNameSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      const ceoCheck = requireCeo(corporation, auth.user);
      if (ceoCheck) return ceoCheck;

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

      const trimmedName = parsed.data.displayName?.trim() ?? "";

      const update: Parameters<ReturnType<typeof db.collection<CorporateSector>>["updateOne"]>[1] =
        trimmedName
          ? {
              $set: {
                displayName: trimmedName,
                updatedAt: new Date(),
              },
            }
          : {
              $set: {
                updatedAt: new Date(),
              },
              $unset: {
                displayName: 1,
              },
            };

      const written = await corporateSectorsCollection(db).updateOne(
        { _id: sector._id, corporationId: corporation._id },
        update
      );
      if (written.matchedCount !== 1)
        return errorResponse(409, "Sector ownership changed. Refresh and try again.");

      return NextResponse.json({
        success: true,
        displayName: trimmedName || null,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
