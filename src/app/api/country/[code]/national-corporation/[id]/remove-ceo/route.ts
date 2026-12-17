// POST /api/country/[code]/national-corporation/[id]/remove-ceo
// Finance-minister-equivalent removes ("fires")
// the seated CEO of one of the country's National Corporations, vacating the
// seat for a fresh SoT appointment. Spec §24.3.
// Auth: requireAuthWithCharacter + assertTreasuryAuthority
// Errors: 400, 401, 403, 404, 429
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { createNotification } from "@/lib/notifications";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { assertTreasuryAuthority } from "@/lib/nationalization/authority";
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
      `api/country/[code]/national-corporation/[id]/remove-ceo:${auth.user.userId}`,
      20,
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

    // Authority: the seated finance minister only.
    const authorized = await assertTreasuryAuthority(db, countryId, auth.user.character._id);
    if (!authorized) {
      return errorResponse(
        403,
        "Only the Secretary of the Treasury (or equivalent) may remove a National Corporation CEO."
      );
    }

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
          name: 1,
        },
      }
    );
    if (!target || !isStateOwned(target)) {
      return errorResponse(404, "National Corporation not found for this country.");
    }

    if (target.ceoVacant || !target.ceoId) {
      return errorResponse(400, "This National Corporation has no seated CEO to remove.");
    }

    const now = new Date();
    const removedUserId = target.userId;

    // Vacate the seat — state-initiated, mirrors the player resign flow.
    await corps.updateOne(
      { _id: target._id },
      {
        $set: { ceoVacant: true, updatedAt: now },
        $unset: { ceoId: "", userId: "", pendingCeoCharacterId: "" },
      }
    );

    // Cleanup any stale CEO votes (a NatCorp seat refills via SoT appointment,
    // not a shareholder election, but clear them so nothing dangles).
    await corporationCeoVotesCollection<Document>(db).deleteMany({ corporationId: target._id });

    if (removedUserId) {
      await createNotification({
        userId: removedUserId,
        type: "ceo_resigned",
        title: "Removed as National Corporation CEO",
        message: `You have been removed as CEO of ${target.name} by the ${countryId} treasury.`,
        metadata: {
          corporationId: target._id.toString(),
          corporationName: target.name,
        },
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
