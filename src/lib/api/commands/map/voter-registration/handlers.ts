import { NextResponse } from "next/server";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { computeVoterRegistrationMap } from "@/lib/map/voterRegistrationService";

export async function GET(request: Request) {
  try {
    const country = (new URL(request.url).searchParams.get("countryId") ?? "US").toUpperCase();
    if (!(country in COUNTRY_CONFIGS)) return errorResponse(400, "Invalid country code");
    return NextResponse.json(
      await computeVoterRegistrationMap(await getDb(), country as CountryId)
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
