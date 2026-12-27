/**
 * GET /api/country/[code]/congress/members?chamber=senate|house
 *
 * Returns current ElectedOfficial records for the requested chamber.
 * Vacancies are DERIVED (totalSeats - filledSeats) — never read from DB rows.
 * Vacant ElectedOfficial rows in the DB are ignored entirely.
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { loadCongressMembers } from "@/lib/congress/queries/loadCongressMembers";

// Re-export for any consumer that still imports types from the route file.
// New consumers should import from "@/lib/congress/types" directly.
export type { CongressMember, CongressMembersResponse } from "@/lib/congress/types";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const requestedCountry = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[requestedCountry]) {
      return errorResponse(400, "Invalid country code");
    }

    const { searchParams } = new URL(request.url);
    const chamber = (searchParams.get("chamber") ?? "senate") as "senate" | "house";

    const db = await getDb();
    return NextResponse.json(await loadCongressMembers(db, requestedCountry, chamber));
  } catch (error) {
    return handleRouteError(error);
  }
}
