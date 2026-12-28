import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireAntagonistToken } from "@/lib/api/requireAntagonistToken";
import { buildAntagonistBrief } from "@/lib/antagonist/brief";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";

/** GET /api/internal/antagonist/[code]/brief returns a compact Situation Brief. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> }
): Promise<NextResponse> {
  try {
    const auth = await requireAntagonistToken(request);
    if (!auth.ok) return auth.response;

    const countryId = (await params).code.trim().toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code.");
    }

    const brief = await buildAntagonistBrief(await getDb(), countryId);
    return NextResponse.json(brief, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
