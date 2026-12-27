import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { draftCharterSchema } from "@/lib/api/schemas/charters";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { draftCharter } from "@/lib/charters/draftCharter";
import { loadCountryParties } from "@/lib/parties/queries/countryParties";

// GET /api/country/[code]/parties — Return all political parties in the country with member counts and leadership
// Auth: public
// Errors: 400
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const includeOrg = searchParams.get("includeOrg") === "1";
    const includeRegionalOrg = searchParams.get("includeRegionalOrg") === "1";

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const result = await loadCountryParties(db, countryId, {
      includeOrg,
      includeRegionalOrg,
      includeFrontier: searchParams.get("includeFrontier") === "1",
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/country/[code]/parties — Phase 6 D6: redirected to charter draft creation.
//
// Players can no longer create a party row directly. They submit a charter
// draft (3 founder userIds + 4-axis platform), and the party only spawns
// once 3-of-3 founders sign. The response redirects callers to
// `/charters/[id]` for the signing flow.
//
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 429
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(`charter-draft:${authResult.user.userId}`, 5, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, draftCharterSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { name, abbreviation, platform, foundersCharacterIds, foundingCohort } = parsed.data;

    // Cross-check character country matches the URL country.
    if (authResult.user.character.countryId !== countryId) {
      return errorResponse(403, "You can only charter a party in your own country");
    }

    const db = await getDb();
    const proposerCharacterId = authResult.user.character._id;
    const founderObjectIds = foundersCharacterIds.map((id) => new ObjectId(id));

    const result = await draftCharter(
      {
        countryId,
        proposedName: name,
        proposedAbbr: abbreviation,
        platform,
        foundersCharacterIds: founderObjectIds,
        proposedBy: proposerCharacterId,
        foundingCohort,
      },
      db
    );

    if (!result.ok) {
      const message =
        result.reason === "founders-not-3"
          ? "Exactly 3 founders required"
          : result.reason === "founders-not-2"
            ? "Exactly 2 founders required"
            : result.reason === "founders-not-1"
              ? "Exactly 1 founder required"
              : result.reason === "founders-not-unique"
                ? "Founders must be distinct characters"
                : result.reason === "proposer-not-founder"
                  ? "Proposer must be one of the founders"
                  : result.reason === "founder-not-found"
                    ? "One of the founders refers to a character that doesn't exist"
                    : result.reason === "founder-not-human"
                      ? "All founders must be human-owned characters"
                      : result.reason === "founder-wrong-country"
                        ? "All founders must belong to the same country as this charter"
                        : result.reason === "founder-not-adjacent"
                          ? "Co-founders must live in your home state or a state adjacent to it"
                          : result.reason === "name-taken"
                            ? "A party or active charter already uses this name"
                            : result.reason === "cohort-state-not-adjacent"
                              ? "Founding-cohort states must be your home state or adjacent to it"
                              : "A party or active charter already uses this abbreviation";
      return errorResponse(400, message, { extra: { reason: result.reason } });
    }

    return NextResponse.json(
      {
        ok: true,
        charterId: result.charterId.toString(),
        redirectTo: `/charters/${result.charterId.toString()}`,
      },
      { status: 201 }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
