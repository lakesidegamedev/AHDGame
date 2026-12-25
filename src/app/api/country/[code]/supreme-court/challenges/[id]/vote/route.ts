// POST /api/country/[code]/supreme-court/challenges/[id]/vote - Sitting US Justice vote on a constitutional challenge.
// Auth: requireHumanSessionWithCharacter
// Errors: 400, 401, 403, 404, 409, 429
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { castConstitutionalChallengeVote } from "@/lib/scotus/commands/constitutionalChallenge";

interface RouteContext {
  params: Promise<{ code: string; id: string }>;
}

const voteSchema = z.object({
  vote: z.enum(["uphold", "strike_down"]),
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const { code, id } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Country not found");
    }
    if (countryId !== "US" || !countryHasFeature("supremeCourtDocket", countryId)) {
      return errorResponse(400, "Constitutional review is currently US-only.");
    }

    const limit = checkRateLimit(`scotus-challenge-vote:${auth.user.userId}`, 20, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, voteSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const result = await castConstitutionalChallengeVote(
      db,
      {
        _id: auth.user.character._id,
        name: auth.user.character.name,
        countryId: auth.user.character.countryId,
      },
      id,
      parsed.data.vote
    );
    if (!result.ok) return errorResponse(result.status, result.error);

    const outcomeLabel =
      result.challenge.status === "struck_down"
        ? "Ruling entered: Struck down."
        : result.challenge.status === "upheld"
          ? "Ruling entered: Upheld."
          : `Vote recorded (${parsed.data.vote === "uphold" ? "Uphold" : "Strike down"}).`;

    return NextResponse.json({
      success: true,
      message: outcomeLabel,
      status: result.challenge.status,
      tally: result.challenge.tally ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
