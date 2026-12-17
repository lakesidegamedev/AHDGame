// GET /api/country/[code]/corp-sectors?corporationId=...
// Sectors of a (non-state-owned) corporation HQ'd in the country, for the bill
// sector-target nationalize picker. Auth: public read. Errors: 400
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ code: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const corpIdParam = new URL(request.url).searchParams.get("corporationId") ?? "";
    if (!ObjectId.isValid(corpIdParam)) return NextResponse.json({ sectors: [] });

    const db = await getDb();
    const corp = await corporationsCollection(db).findOne(
      { _id: new ObjectId(corpIdParam) },
      { projection: { _id: 1, countryId: 1, countryOwnerId: 1, ownershipState: 1 } }
    );
    if (!corp || corp.countryId !== countryId || isStateOwned(corp)) {
      return NextResponse.json({ sectors: [] });
    }
    const sectors = await corporateSectorsCollection(db)
      .find(
        { corporationId: corp._id, countryId },
        { projection: { _id: 1, sectorType: 1, stateId: 1 } }
      )
      .toArray();
    return NextResponse.json({
      sectors: sectors.map((s) => ({
        sectorId: String(s._id),
        sectorType: s.sectorType,
        stateId: s.stateId,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
