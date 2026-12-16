// POST /api/country/[code]/national-corporation/[id]/appoint-ceo
// Finance-minister-equivalent (Secretary of the Treasury / Chancellor / etc.,
// minister) nominates a CEO for one of the country's National
// Corporations. The nominee takes the seat via the existing
// POST /api/corporations/[id]/ceo/accept flow. Spec §24.3.
// Auth: requireAuthWithCharacter + assertTreasuryAuthority
// Errors: 400, 401, 403, 404, 409, 429
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { createNotification } from "@/lib/notifications";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { assertTreasuryAuthority } from "@/lib/nationalization/authority";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";

const appointSchema = z.object({ nomineeCharacterId: z.string().length(24) });

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/national-corporation/[id]/appoint-ceo:${auth.user.userId}`,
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

    const parsed = await parseJsonBody(request, appointSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    if (!ObjectId.isValid(parsed.data.nomineeCharacterId)) {
      return errorResponse(400, "Invalid nominee ID");
    }
    const nomineeId = new ObjectId(parsed.data.nomineeCharacterId);

    const db = await getDb();

    // Authority: the seated finance minister only.
    const authorized = await assertTreasuryAuthority(db, countryId, auth.user.character._id);
    if (!authorized) {
      return errorResponse(
        403,
        "Only the Secretary of the Treasury (or equivalent) may appoint a National Corporation CEO."
      );
    }

    const corps = corporationsCollection(db);
    const target = await corps.findOne(
      { ...idQuery, countryOwnerId: countryId },
      { projection: { _id: 1, name: 1, countryOwnerId: 1, ownershipState: 1 } }
    );
    if (!target || !isStateOwned(target)) {
      return errorResponse(404, "National Corporation not found for this country.");
    }

    // Nominee must exist and reside in this country (country-wide appointment).
    const nominee = await charactersCollection(db).findOne(
      { _id: nomineeId },
      { projection: { countryId: 1, name: 1, userId: 1 } }
    );
    if (!nominee) {
      return errorResponse(404, "Nominee not found");
    }
    if (nominee.countryId !== countryId) {
      return errorResponse(400, "The nominee must reside in this country.");
    }

    // Eligibility: nominee must not currently be CEO of any corporation
    // (player or national) — the same rule the accept route enforces.
    const existingCeo = await corps.findOne(
      { ceoId: nomineeId, ceoVacant: { $ne: true } },
      { projection: { name: 1 } }
    );
    if (existingCeo) {
      return errorResponse(409, `${nominee.name} is already CEO of ${existingCeo.name}.`);
    }

    const now = new Date();
    await corps.updateOne(
      { _id: target._id },
      { $set: { pendingCeoCharacterId: nomineeId, updatedAt: now } }
    );

    if (nominee.userId) {
      await createNotification({
        userId: nominee.userId,
        type: "ceo_vote_offer",
        title: "National Corporation CEO offer",
        message: `You have been nominated as CEO of ${target.name}. Accept to take the seat.`,
        metadata: {
          corporationId: target._id.toString(),
          corporationName: target.name,
        },
      });
    }

    return NextResponse.json({ success: true, pendingCeoCharacterId: nomineeId.toString() });
  } catch (error) {
    return handleRouteError(error);
  }
}
