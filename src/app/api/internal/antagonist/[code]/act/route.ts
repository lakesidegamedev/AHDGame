import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireAntagonistToken } from "@/lib/api/requireAntagonistToken";
import { parseJsonBody } from "@/lib/api/validate";
import { antagonistActSchema, executeAntagonistAction } from "@/lib/antagonist/act";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";

/** POST /api/internal/antagonist/[code]/act executes one validated antagonist action. */
export async function POST(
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

    const parsed = await parseJsonBody(request, antagonistActSchema, { maxBytes: 16384 });
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const outcome = await executeAntagonistAction(await getDb(), countryId, parsed.data);
    return NextResponse.json(outcome.body, {
      status: outcome.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
