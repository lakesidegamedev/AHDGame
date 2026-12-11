// POST /api/country/[code]/national-corporation/[id]/mandate
// Finance-minister-equivalent sets a National
// Corporation's public-service posture: corp-wide default, a per-sector override,
// or clearing a sector back to the default. Spec §11.4 / §24.
// Auth: requireAuthWithCharacter + assertTreasuryAuthority
// Errors: 400, 401, 403, 404, 429
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { assertTreasuryAuthority } from "@/lib/nationalization/authority";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import {
  setCorpMandate,
  setSectorMandate,
  clearSectorMandate,
} from "@/lib/nationalization/mandateControl";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const mandateSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("corp"),
    priceControlled: z.boolean(),
    employmentGuaranteed: z.boolean(),
  }),
  z.object({
    scope: z.literal("sector"),
    sectorId: z.string().length(24),
    priceControlled: z.boolean(),
    employmentGuaranteed: z.boolean(),
  }),
  z.object({
    scope: z.literal("sectorClear"),
    sectorId: z.string().length(24),
  }),
]);

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/national-corporation/[id]/mandate:${auth.user.userId}`,
      30,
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

    const parsed = await parseJsonBody(request, mandateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();

    const corps = corporationsCollection(db);
    const target = await corps.findOne(
      { ...idQuery, countryOwnerId: countryId },
      { projection: { _id: 1, countryOwnerId: 1, ownershipState: 1, ceoVacant: 1, ceoId: 1 } }
    );
    if (!target || !isStateOwned(target)) {
      return errorResponse(404, "National Corporation not found for this country.");
    }
    const corpId = target._id;

    // The seated CEO runs the corporation and may set its mandates, as may the
    // finance minister (treasury authority).
    const viewerIsCeo =
      !target.ceoVacant && target.ceoId != null && target.ceoId.equals(auth.user.character._id);
    const authorized =
      viewerIsCeo || (await assertTreasuryAuthority(db, countryId, auth.user.character._id));
    if (!authorized) {
      return errorResponse(
        403,
        "Only the seated CEO or the Secretary of the Treasury (or equivalent) may set a National Corporation mandate."
      );
    }

    const body = parsed.data;
    if (body.scope === "corp") {
      await setCorpMandate(db, corpId, {
        priceControlled: body.priceControlled,
        employmentGuaranteed: body.employmentGuaranteed,
      });
    } else if (body.scope === "sector") {
      if (!ObjectId.isValid(body.sectorId)) {
        return errorResponse(400, "Invalid sector ID");
      }
      await setSectorMandate(db, corpId, new ObjectId(body.sectorId), {
        priceControlled: body.priceControlled,
        employmentGuaranteed: body.employmentGuaranteed,
      });
    } else {
      if (!ObjectId.isValid(body.sectorId)) {
        return errorResponse(400, "Invalid sector ID");
      }
      await clearSectorMandate(db, corpId, new ObjectId(body.sectorId));
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    // Engine throws "Sector not found..." for cross-corp tampering → 404.
    if (error instanceof Error && /sector not found/i.test(error.message)) {
      return errorResponse(404, error.message);
    }
    return handleRouteError(error);
  }
}
