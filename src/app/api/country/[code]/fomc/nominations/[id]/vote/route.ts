/**
 * POST /api/country/[code]/fomc/nominations/[id]/vote — Senator votes on an FOMC nomination
 *
 * The Senate confirmation that actually works: real player senators cast
 * for/against/abstain on a pending Fed chair / governor nomination, written into
 * the same `votes` map + tally fields the nomination lifecycle re-tallies at
 * resolution (`computeCabinetNominationTally` reads `nom.votes`). Mirrors the
 * cabinet nomination vote route. Senate only — the FOMC has no dual-chamber path.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseObjectId } from "@/lib/utils/objectId";
import { clearWhippedFromVote } from "@/lib/congress/clearWhippedVote";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import { CONGRESS_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { buildEmbeddedVoteTallyUpdate } from "@/lib/votes/embeddedVoteTally";
import { getGameTime } from "@/lib/time/gameTime";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { FomcNomination } from "@/lib/db/types/centralBank";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

const voteSchema = z.object({
  vote: z.enum(["for", "against", "abstain"]),
});

// POST /api/country/[code]/fomc/nominations/[id]/vote — Senator votes for/against/abstain.
// Auth: requireBasicAuth. Errors: 400, 401, 403, 404, 409, 429
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const nominationOid = parseObjectId(id);
    if (!nominationOid) {
      return errorResponse(400, "Invalid nomination ID");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const limit = checkRateLimit(
      `fomc:${authUser.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, voteSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { vote } = parsed.data;

    const db = await getDb();
    const now = new Date();
    // Game-clock deadline so a drifted real clock can't open/close early.
    const gameTime = await getGameTime();

    const nomination = await fomcNominationsCollection(db).findOne({
      _id: nominationOid,
      countryId,
      status: "active",
    });
    if (!nomination) {
      return errorResponse(404, "Nomination not found or voting closed");
    }
    if (
      isVotingDeadlinePassed(
        undefined,
        gameTime.effectiveNow,
        nomination.votingEndsOnTurn,
        gameTime.currentTurn
      )
    ) {
      return errorResponse(409, "Voting has ended");
    }

    const myCharacter = await charactersCollection(db).findOne(
      { userId: new ObjectId(authUser.userId) },
      { projection: { _id: 1 } }
    );
    if (!myCharacter) {
      return errorResponse(400, "No character");
    }

    // Senate only. The senator must sit in the nomination's own country — a
    // foreign legislator cannot confirm another nation's central bank.
    const senator = await electedOfficialsCollection(db).findOne({
      characterId: myCharacter._id,
      officeType: "senate",
      countryId,
    });
    if (!senator) {
      return errorResponse(403, "Only Senators of this country can vote on Fed nominations");
    }

    const updateResult = await fomcNominationsCollection(db).updateOne(
      { _id: nominationOid, status: "active" },
      buildEmbeddedVoteTallyUpdate({
        voteField: "votes",
        voteKey: myCharacter._id.toString(),
        vote,
        tallyFieldByVote: {
          for: "votesFor",
          against: "votesAgainst",
          abstain: "votesAbstain",
        },
        updatedAt: now,
      })
    );
    if (updateResult.matchedCount === 0) {
      return errorResponse(404, "Nomination not found or voting closed");
    }

    await clearWhippedFromVote(db, "fomcNominations", nominationOid, myCharacter._id);

    return NextResponse.json({ success: true, message: `Vote recorded: ${vote}` });
  } catch (error) {
    return handleRouteError(error);
  }
}
