import { NextResponse } from "next/server";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { computeMomentumMap } from "@/lib/map/momentumService";
import { getDb } from "@/lib/mongodb";

export async function GET(request: Request) {
  try {
    const country = (
      new URL(request.url).searchParams.get("countryId") ?? COUNTRY_CONFIGS.US.id
    ).toUpperCase();
    if (!(country in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Invalid country code");
    }
    return NextResponse.json(await computeMomentumMap(await getDb(), country as CountryId), {
      headers: { "Cache-Control": "no-store, no-transform" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
