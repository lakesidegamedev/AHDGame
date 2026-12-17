import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
/**
 * POST /api/whitehouse/scotus/nominations/[id]/vote — Senator votes on a SCOTUS nomination
 *
 * Mirrors /api/whitehouse/cabinet/nominations/[id]/vote exactly (Senate-only
 * branch) — reuses the same embedded-vote-tally + whip-clear helpers.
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
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";

const voteSchema = z.object({
  vote: z.enum(["for", "against", "abstain"]),
});

// POST /api/whitehouse/scotus/nominations/[id]/vote — Senator votes for, against, or abstains on a SCOTUS nomination.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const nominationOid = parseObjectId(id);
    if (!nominationOid) {
      return errorResponse(400, "Invalid nomination ID");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const limit = checkRateLimit(
      `scotus:${authUser.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, voteSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { vote } = parsed.data;

    const db = await getDb();
    const now = new Date();
    const gameTime = await getGameTime();

    const nomination = await scotusNominationsCollection(db).findOne({
      _id: nominationOid,
      status: "active",
    });
    if (!nomination) {
      return errorResponse(404, "Nomination not found or voting closed");
    }
    if (
      isVotingDeadlinePassed(
        nomination.votingEndsAt,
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

    const senatorOfficial = await electedOfficialsCollection(db).findOne({
      characterId: myCharacter._id,
      ...officialsCountryScope(nomination.countryId ?? "US"),
      officeType: "senate",
    });
    if (!senatorOfficial) {
      return errorResponse(403, "Only Senators can vote on Justice nominations");
    }

    const voteKey = myCharacter._id.toString();
    const updateResult = await scotusNominationsCollection(db).updateOne(
      { _id: nominationOid, status: "active" },
      buildEmbeddedVoteTallyUpdate({
        voteField: "votes",
        voteKey,
        vote,
        tallyFieldByVote: { for: "votesFor", against: "votesAgainst", abstain: "votesAbstain" },
        updatedAt: now,
      })
    );
    if (updateResult.matchedCount === 0) {
      return errorResponse(404, "Nomination not found or voting closed");
    }

    await clearWhippedFromVote(db, "scotusNominations", nominationOid, myCharacter._id);

    return NextResponse.json({ success: true, message: `Vote recorded: ${vote}` });
  } catch (error) {
    return handleRouteError(error);
  }
}
