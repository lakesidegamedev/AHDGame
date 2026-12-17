import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
// POST /api/country/[code]/national-corporation/[id]/resign-ceo
// The seated CEO of a National Corporation voluntarily resigns, vacating the
// seat for a fresh State-official (SoT) appointment. This is the CEO-initiated
// counterpart to remove-ceo (which is treasury-driven); it mirrors the same
// vacate mutation but is authorized to the seated CEO rather than an official.
// Auth: requireAuthWithCharacter + viewer must be the seated CEO
// Errors: 400, 401, 403, 404, 429
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/national-corporation/[id]/resign-ceo:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const idQuery = corporationQueryFromParamId(id);
    if (!idQuery) {
      return errorResponse(400, "Invalid corporation ID");
    }

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const corps = corporationsCollection(db);
      const target = await corps.findOne(
        { ...idQuery, countryOwnerId: countryId },
        {
          projection: {
            _id: 1,
            countryOwnerId: 1,
            ownershipState: 1,
            ceoVacant: 1,
            ceoId: 1,
            userId: 1,
          },
        }
      );
      if (!target || !isStateOwned(target)) {
        return errorResponse(404, "National Corporation not found for this country.");
      }

      if (target.ceoVacant || !target.ceoId) {
        return errorResponse(400, "This National Corporation has no seated CEO.");
      }

      // Only the seated CEO may resign themselves.
      if (!target.userId || target.userId.toString() !== auth.user.userId) {
        return errorResponse(403, "Only the seated CEO of this National Corporation may resign.");
      }

      const now = new Date();

      // Vacate the seat — mirrors the treasury-driven remove-ceo flow. A NatCorp
      // seat refills via SoT appointment, not a shareholder election.
      const vacated = await corps.updateOne(
        {
          _id: target._id,
          ceoId: target.ceoId,
          userId: target.userId,
          ceoVacant: { $ne: true },
          countryOwnerId: countryId,
        },
        {
          $set: { ceoVacant: true, updatedAt: now },
          $unset: { ceoId: "", userId: "", pendingCeoCharacterId: "" },
        }
      );

      if (vacated.matchedCount !== 1)
        return errorResponse(409, "CEO holder changed. Refresh and try again.");

      // Clear any dangling CEO votes so nothing stale carries into the next seat.
      await corporationCeoVotesCollection<Document>(db).deleteMany({ corporationId: target._id });

      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
