import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withNoStore } from "@/lib/api/withNoStore";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { isSameCountry } from "@/lib/api/sameCountry";
import { getGameTime } from "@/lib/time/gameTime";
import { initiateLeadershipChallenge } from "@/lib/countries/uk/leadership/leadershipCommands";

const challengeBodySchema = z
  .object({
    challengerCharacterId: z.string().trim().min(1).optional(),
  })
  .strict();

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/parties/[id]/leadership/challenge — file the first
// letter/nomination against the sitting party leader (MPs only for removal;
// any party member when naming a challenger for a member-backed contest).
// Auth: requireAuthWithCharacter; party member.
// Errors: 400, 401, 403, 404, 409, 429
async function postHandler(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    if (authResult.user.isBanned) {
      return errorResponse(403, "Account is banned");
    }
    const authUser = authResult.user;

    const limit = checkRateLimit(`leadership:${authUser.userId}`, 30, 60000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    let challengerCharacterId: string | undefined;
    const rawBody = await request.text();
    if (rawBody.trim() !== "") {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        return errorResponse(400, "Invalid JSON payload");
      }
      const parsedBody = challengeBodySchema.safeParse(jsonBody);
      if (!parsedBody.success) {
        return errorResponse(400, "Invalid challenge payload");
      }
      challengerCharacterId = parsedBody.data.challengerCharacterId;
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }
    if (authUser.character.party !== partyId || !isSameCountry(authUser.character, party)) {
      return errorResponse(403, "You must be a member of this party to challenge its leader");
    }

    const gameTime = await getGameTime();
    const actor = {
      _id: authUser.character._id,
      name: authUser.character.name,
      party: authUser.character.party,
    };
    const result = challengerCharacterId
      ? await initiateLeadershipChallenge(
          db,
          countryId,
          String(party.sequentialId),
          actor,
          gameTime.currentTurn,
          gameTime.effectiveNow,
          { challengerCharacterId }
        )
      : await initiateLeadershipChallenge(
          db,
          countryId,
          String(party.sequentialId),
          actor,
          gameTime.currentTurn,
          gameTime.effectiveNow
        );
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

export const POST = withNoStore(postHandler);
