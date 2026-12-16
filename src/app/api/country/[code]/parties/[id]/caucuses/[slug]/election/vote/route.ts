import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { isInNewCharacterCooldown } from "@/lib/auth/newCharacterCooldown";
import { getLeadershipEligibility } from "@/lib/parties/leadershipTenure";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { findCaucusBySlug } from "@/lib/db/caucusLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { CaucusMembership } from "@/lib/db/types/caucus";
import type {
  CaucusChairCandidate,
  CaucusChairElection,
  CaucusChairVote,
} from "@/lib/db/types/caucusChairElection";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { caucusChairVotesCollection } from "@/lib/db/repositories/caucusChairVotes";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { caucusChairElectionsCollection } from "@/lib/db/repositories/caucusChairElections";
import { caucusChairCandidatesCollection } from "@/lib/db/repositories/caucusChairCandidates";

const bodySchema = z
  .object({
    candidateId: z
      .string()
      .regex(/^[0-9a-fA-F]{24}$/, "Candidate id must be a valid ObjectId")
      .optional(),
    withdraw: z.boolean().optional(),
  })
  .refine((value) => value.withdraw === true || !!value.candidateId, {
    message: "Candidate id is required unless withdrawing your vote.",
    path: ["candidateId"],
  });

// POST /api/country/[code]/parties/[id]/caucuses/[slug]/election/vote — Cast or change a vote in the caucus chair election
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string; slug: string }> }
) {
  try {
    const { code, id, slug } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }
    const partyId = String(party.sequentialId);
    const resolved = await findCaucusBySlug(db, countryId, partyId, slug);
    if (!resolved) {
      return errorResponse(404, "Caucus not found");
    }
    const { caucus } = resolved;

    const membership = await caucusMembershipsCollection(db).findOne({
      caucusId: caucus._id,
      memberType: "character",
      memberId: auth.user.character._id,
      status: "active",
    });
    if (!membership) {
      return errorResponse(403, "Only active caucus members may vote in this election.");
    }

    const election = await caucusChairElectionsCollection(db).findOne({
      caucusId: caucus._id,
      status: "voting",
    });
    if (!election) {
      return errorResponse(404, "No active caucus chair election found.");
    }

    // 24h new-character cooldown, waived for founding elections exactly as the
    // national and state party-leadership routes waive it. This check used to
    // run BEFORE the election was loaded, so it could not see `founding` at
    // all: a founding caucus race blocked new players that the other two
    // routes let vote (#593).
    if (!election.founding) {
      const userDoc = await usersCollection<Document>(db).findOne(
        { _id: auth.user.character.userId },
        { projection: { createdAt: 1 } }
      );
      const cooldown = isInNewCharacterCooldown({
        userCreatedAt: userDoc?.createdAt ?? new Date(0),
        characterCreatedAt: auth.user.character.createdAt,
        partyJoinedAt: auth.user.character.partyJoinedAt,
        includePartyJoinedAt: false,
      });
      if (cooldown.blocked) {
        return errorResponse(
          403,
          "New characters can't vote in caucus chair elections for 24 hours. Try again later.",
          { extra: { unblockAt: cooldown.unblockAt.toISOString() } }
        );
      }
    }

    // Minimum party tenure before voting in caucus chair elections
    // (leadershipTenure.ts). Orthogonal to the cooldown above; likewise waived
    // for founding elections.
    const currentTurn = await getCurrentTurn(db);
    if (!election.founding) {
      // Canonical `partyId`, not the raw `id` path segment ("07" vs "7").
      const tenure = getLeadershipEligibility(auth.user.character, currentTurn, partyId);
      if (!tenure.eligible) {
        return errorResponse(
          403,
          `You must be a member of this party for ${tenure.turnsRemaining} more turn${tenure.turnsRemaining === 1 ? "" : "s"} before you can vote in leadership elections.`,
          { extra: { turnsRemaining: tenure.turnsRemaining } }
        );
      }
    }

    const now = new Date();
    if (parsed.data.withdraw) {
      await caucusChairVotesCollection(db).deleteOne({
        electionId: election._id,
        voterId: auth.user.character._id,
      });

      return NextResponse.json({
        success: true,
        message: "Your caucus chair vote has been withdrawn.",
      });
    }

    const candidateOid = new ObjectId(parsed.data.candidateId!);
    const candidate = await caucusChairCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: candidateOid,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(404, "Candidate not found or no longer active.");
    }

    await caucusChairVotesCollection(db).updateOne(
      { electionId: election._id, voterId: auth.user.character._id },
      {
        $set: {
          caucusId: caucus._id,
          candidateId: candidate.characterId,
          updatedAt: now,
        },
        $setOnInsert: {
          _id: new ObjectId(),
          electionId: election._id,
          voterId: auth.user.character._id,
          createdAt: now,
        },
      },
      { upsert: true }
    );

    return NextResponse.json({
      success: true,
      message: `Voted for ${candidate.characterName} in the caucus chair election.`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
