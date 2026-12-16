import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { canonicalRegionId, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { stateProjection } from "@/app/api/game/states/projection";
import { statesCollection } from "@/lib/db/repositories/states";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// GET /api/country/[code]/region/[id] — Return the state document for a region
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = canonicalRegionId(countryId, id);

    const db = await getDb();
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: stateProjection }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }
    return NextResponse.json(state, {
      headers: {
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400, no-transform",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
