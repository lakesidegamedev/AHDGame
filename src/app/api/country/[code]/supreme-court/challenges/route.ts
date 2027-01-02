// GET /api/country/[code]/supreme-court/challenges - List constitutional challenges and filing eligibility.
// POST /api/country/[code]/supreme-court/challenges - File a US constitutional challenge.
// Auth: requireAuth (GET), requireHumanSessionWithCharacter (POST)
// Errors: 400, 401, 403, 404, 409, 429
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import type { ConstitutionalChallenge } from "@/lib/db/types/constitutionalChallenge";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { challengeVotingCloseTurn } from "@/lib/scotus/rules/constitutionalChallenge";
import {
  fileConstitutionalChallenge,
  listChallengeableTargets,
  listConstitutionalChallenges,
  resolveCharacterChallengeStanding,
} from "@/lib/scotus/commands/constitutionalChallenge";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const fileChallengeSchema = z.object({
  targetType: z.enum(["governor_executive_order", "pac_contribution_law", "pac_audit"]),
  targetId: z.string().min(1).max(64),
});

function serializeChallenge(c: ConstitutionalChallenge) {
  const votes: Record<
    string,
    {
      seatNumber: number;
      characterId: string;
      tenureId: string;
      justiceName: string;
      vote: "uphold" | "strike_down";
      votedAtTurn: number;
    }
  > = {};
  for (const [key, ballot] of Object.entries(c.votes ?? {})) {
    votes[key] = {
      seatNumber: ballot.seatNumber,
      characterId: ballot.characterId.toString(),
      tenureId: ballot.tenureId,
      justiceName: ballot.justiceName,
      vote: ballot.vote,
      votedAtTurn: ballot.votedAtTurn,
    };
  }
  return {
    id: c._id.toString(),
    countryId: c.countryId,
    targetType: c.targetType,
    targetId: c.targetId,
    targetTitle: c.targetTitle,
    targetSummary: c.targetSummary,
    stateId: c.stateId ?? null,
    axis: c.axis,
    targetLean: c.targetLean,
    filedByHref: c.filedByCharacterId
      ? `/character/${c.filedByCharacterId}`
      : `/politicians/npp/${c.filedByNppId}`,
    filedByName: c.filedByName,
    filedByRole: c.filedByRole,
    filedAtTurn: c.filedAtTurn,
    rulingByTurn: c.votingClosesAtTurn ?? challengeVotingCloseTurn(c.filedAtTurn),
    status: c.status,
    votes,
    tally: c.tally ?? null,
    decidedAtTurn: c.decidedAtTurn ?? null,
    decidedAt: c.decidedAt ? c.decidedAt.toISOString() : null,
  };
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Country not found");
    }
    if (!countryHasFeature("supremeCourtDocket", countryId)) {
      return NextResponse.json({
        challenges: [],
        eligibleTargets: [],
        standingRole: null,
        canFile: false,
        canVote: false,
        mySeatNumber: null,
      });
    }

    const db = await getDb();
    const char = auth.user.character;
    const challenges = await listConstitutionalChallenges(db, countryId);
    const eligibleTargets = await listChallengeableTargets(db, countryId, challenges, char?._id);

    const [standingRole, seat] = char
      ? await Promise.all([
          resolveCharacterChallengeStanding(db, { _id: char._id, name: char.name }, countryId),
          supremeCourtSeatsCollection(db).findOne(
            { countryId: "US", justiceCharacterId: char._id, justiceMode: "character" },
            { projection: { seatNumber: 1 } }
          ),
        ])
      : [null, null];

    return NextResponse.json(
      {
        challenges: challenges.map(serializeChallenge),
        eligibleTargets,
        standingRole,
        canFile: standingRole !== null,
        canVote: seat != null,
        mySeatNumber: seat?.seatNumber ?? null,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Country not found");
    }
    if (!countryHasFeature("supremeCourtDocket", countryId)) {
      return errorResponse(400, "Constitutional review is currently US-only.");
    }

    const limit = checkRateLimit(`scotus-challenge:${auth.user.userId}`, 10, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, fileChallengeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const result = await fileConstitutionalChallenge(
      db,
      {
        _id: auth.user.character._id,
        name: auth.user.character.name,
        countryId: auth.user.character.countryId,
      },
      parsed.data,
      countryId
    );
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json(
      {
        success: true,
        message: "Constitutional challenge filed with the Supreme Court.",
        challenge: serializeChallenge(result.challenge),
      },
      { status: 201 }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
