// POST /api/country/[code]/national-corporation/[id]/profit-split
// The seated CEO sets the share of operating profit retained in the corp
// (0–75; ≥25% always remits to the budget). Spec P6g §5.1.
// Auth: requireAuthWithCharacter + seated-CEO check. Errors: 400, 401, 403, 404, 429
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { clampRetentionPercent } from "@/lib/nationalization/ceoFinance";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { requireSeatedCeo } from "@/lib/nationalization/ceoRouteGuard";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const schema = z.object({ retentionPercent: z.number() });

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/national-corporation/[id]/profit-split:${auth.user.userId}`,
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

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const target = await corporationsCollection(db).findOne(
      { ...idQuery, countryOwnerId: countryId },
      { projection: { _id: 1, countryOwnerId: 1, ownershipState: 1, ceoVacant: 1, ceoId: 1 } }
    );
    if (!target || !isStateOwned(target)) {
      return errorResponse(404, "National Corporation not found for this country.");
    }
    const ceoGate = requireSeatedCeo(target, auth.user.character._id);
    if (ceoGate) return ceoGate;

    const retentionPercent = clampRetentionPercent(parsed.data.retentionPercent);
    await corporationsCollection(db).updateOne(
      { _id: target._id },
      { $set: { profitRetentionPercent: retentionPercent, updatedAt: new Date() } }
    );

    return NextResponse.json({ success: true, retentionPercent });
  } catch (error) {
    return handleRouteError(error);
  }
}
