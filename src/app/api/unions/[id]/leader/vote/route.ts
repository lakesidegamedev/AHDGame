/**
 * GET/POST /api/unions/[id]/leader/vote, leadership election tallies and ballot.
 * Only organizers who funded a drive may vote once the union is organized enough.
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId, type Filter } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { bulkFetchCharacterNames } from "@/lib/db/characterLookup";
import type { Character } from "@/lib/db/types/character";
import type { Union } from "@/lib/db/types/union";
import type { UnionLeaderVote, UnionOrganizer } from "@/lib/db/types/union";
import { voteUnionLeader } from "@/lib/unions/commands/voteUnionLeader";
import {
  isUnionLeadershipElectionOpen,
  LEADERSHIP_ELECTION_MIN_STRENGTH,
  unionStrength,
} from "@/lib/unions/unionEconomy";
import {
  dedupeUnionLeaderVotes,
  loadUnionVoteWeights,
  seatedPlayerPresidentId,
  tallyUnionLeaderVoteWeights,
  tallyUnionLeaderVotes,
} from "@/lib/unions/unionLeadershipVote";
import { resolveUnionOwner } from "@/lib/unions/unionOwnerDisplay";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { isSameCountry } from "@/lib/api/sameCountry";
import { isUnionsBanned } from "@/lib/labour/unionLaws";
import { isUnionProsecutionBarred } from "@/lib/unions/unionProsecutionBar";
import type { CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { unionLeaderVotesCollection } from "@/lib/db/repositories/unionLeaderVotes";
import { unionOrganizersCollection } from "@/lib/db/repositories/unionOrganizers";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const voteSchema = z.object({
  candidateCharacterId: schemas.objectId,
});

async function handleGET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid union ID");
    }

    const db = await getDb();
    const unionObjectId = new ObjectId(id);
    const union = await unionsCollection(db).findOne({ _id: unionObjectId });
    if (!union) {
      return errorResponse(404, "Union not found");
    }

    const [votesRaw, organizerDocs, user, weights, leader] = await Promise.all([
      unionLeaderVotesCollection(db).find({ unionId: unionObjectId }).toArray(),
      // The full roster, not just a count. Legacy organizers carry no `strength`
      // field and are dropped from the weight map, but they still belong on the
      // membership list, so read the documents rather than reusing the map.
      unionOrganizersCollection(db)
        .find(
          { unionId: unionObjectId },
          { projection: { characterId: 1, strength: 1, organizeCount: 1 } }
        )
        .toArray(),
      getAuthUserWithCharacter(),
      loadUnionVoteWeights(db, unionObjectId),
      // NPP presidents live in `npps` (`ownerType: "npp"`). Looking them up as
      // characters is what rendered "Unknown" on the union dashboard.
      resolveUnionOwner(db, union, { includeAvatar: true }),
    ]);
    const organizerCount = organizerDocs.length;

    const votes = dedupeUnionLeaderVotes(votesRaw);
    const incumbentId = seatedPlayerPresidentId(union);
    const tally = tallyUnionLeaderVotes(votesRaw, weights, incumbentId);
    const leaderCharacterId = union.ownerId?.toString() ?? null;
    // Organizers and vote tallies are always player characters. The sitting
    // president may be an NPP, resolved separately above, so omit that id
    // from the character name batch when `ownerType` says so.
    const nameLookupIds = [
      ...new Set([
        ...votes.map((v) => v.candidateCharacterId.toString()),
        ...organizerDocs.map((o) => o.characterId.toString()),
        ...(leaderCharacterId && union.ownerType !== "npp" ? [leaderCharacterId] : []),
      ]),
    ];
    const charMap = await bulkFetchCharacterNames(db, nameLookupIds, { includeAvatar: true });

    // Ballots are weighted by banked organizing strength, so the number next to
    // a candidate is strength backing them, not a headcount.
    const counts = tallyUnionLeaderVoteWeights(votesRaw, weights);

    const tallies = [...counts.entries()]
      .map(([characterId, voteCount]) => ({
        characterId,
        name: charMap.get(characterId)?.name ?? "Unknown",
        sequentialId: charMap.get(characterId)?.sequentialId,
        avatarUrl: charMap.get(characterId)?.avatarUrl,
        votes: voteCount,
      }))
      .sort((a, b) => b.votes - a.votes);

    let myVote: string | null = null;
    let canVote = false;
    let myVotingPower = 0;
    if (user?.character) {
      myVotingPower = weights.get(user.character._id.toString()) ?? 0;
      // Same refusals the vote command applies, so the ballot is never live
      // for a voter every click would be refused for.
      canVote =
        myVotingPower > 0 &&
        isUnionLeadershipElectionOpen(union) &&
        isSameCountry(user.character, { countryId: union.countryId as CountryId }) &&
        !(await isUnionsBanned(db, union.countryId as CountryId)) &&
        !(await isUnionProsecutionBarred(db, user.character._id));
      const myVoteDoc = votes.find(
        (v) => v.voterCharacterId.toString() === user.character!._id.toString()
      );
      myVote = myVoteDoc?.candidateCharacterId.toString() ?? null;
    }

    const candidateCountryFilter: Filter<Character> = countryHasFeature("usApi", union.countryId)
      ? { $or: [{ countryId: "US" as const }, { countryId: { $exists: false } }] }
      : { countryId: union.countryId };
    // The vote command accepts a seated president even after they moved away,
    // so reaffirming them must stay possible from the ballot.
    const candidates = canVote
      ? await charactersCollection(db)
          .find(
            {
              $and: [
                incumbentId && ObjectId.isValid(incumbentId)
                  ? { $or: [candidateCountryFilter, { _id: new ObjectId(incumbentId) }] }
                  : candidateCountryFilter,
                {
                  $or: [
                    { unionLeaderOf: null },
                    { unionLeaderOf: { $exists: false } },
                    { unionLeaderOf: union._id },
                  ],
                },
              ],
            },
            { projection: { name: 1, sequentialId: 1, avatarUrl: 1 } }
          )
          .sort({ name: 1 })
          .limit(250)
          .toArray()
      : [];

    // Roster with influence: shows who else holds sway in the union and how far behind you are.
    const organizerCharIds = organizerDocs
      .map((o) => o.characterId)
      .filter((cid): cid is ObjectId => ObjectId.isValid(cid));
    const organizerChars = organizerCharIds.length
      ? await charactersCollection(db)
          .find({ _id: { $in: organizerCharIds } }, { projection: { _id: 1, userId: 1 } })
          .toArray()
      : [];
    const organizerBorderMap = await fetchBordersByUserIds(
      db,
      organizerChars
        .map((c) => c.userId)
        .filter((uid): uid is NonNullable<typeof uid> => Boolean(uid))
    );
    const userIdByCharId = new Map(
      organizerChars.map((c) => [c._id.toString(), c.userId?.toString() ?? null])
    );
    const totalBankedStrength = organizerDocs.reduce(
      (sum, organizer) => sum + Math.max(0, organizer.strength ?? 0),
      0
    );
    const organizers = organizerDocs
      .map((organizer) => {
        const characterId = organizer.characterId.toString();
        const strength = Math.max(0, organizer.strength ?? 0);
        const userId = userIdByCharId.get(characterId);
        const border = userId ? organizerBorderMap.get(userId) : undefined;
        return {
          characterId,
          name: charMap.get(characterId)?.name ?? "Unknown",
          sequentialId: charMap.get(characterId)?.sequentialId ?? null,
          avatarUrl: charMap.get(characterId)?.avatarUrl ?? null,
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
          strength,
          organizeCount: organizer.organizeCount ?? 0,
          influencePct: totalBankedStrength > 0 ? (strength / totalBankedStrength) * 100 : 0,
          isLeader: characterId === leaderCharacterId,
        };
      })
      .sort((a, b) => b.strength - a.strength || a.name.localeCompare(b.name));

    return NextResponse.json({
      electionOpen: isUnionLeadershipElectionOpen(union),
      minStrength: LEADERSHIP_ELECTION_MIN_STRENGTH,
      strength: unionStrength(union),
      organizerCount,
      organizers,
      totalBankedStrength,
      leader: leader
        ? {
            characterId: leader.id,
            name: leader.name,
            sequentialId: leader.sequentialId,
            avatarUrl: leader.avatarUrl,
            borderKey: leader.borderKey,
            tintColor: leader.tintColor,
            isNPP: leader.isNPP,
          }
        : leaderCharacterId
          ? {
              // Seat is filled but the owner doc is missing, keep the id so
              // the UI still knows a presidency exists, and fall back to Unknown.
              characterId: leaderCharacterId,
              name: "Unknown",
              sequentialId: null,
              avatarUrl: null,
              borderKey: null,
              tintColor: null,
              isNPP: union.ownerType === "npp",
            }
          : null,
      tallies,
      myVote,
      canVote,
      myVotingPower,
      candidates: candidates.map((candidate) => ({
        characterId: candidate._id.toString(),
        name: candidate.name,
        sequentialId: candidate.sequentialId ?? null,
        avatarUrl: candidate.avatarUrl ?? null,
      })),
      totalVoters: votes.length,
      pendingLeaderCharacterId: union.pendingLeaderCharacterId?.toString() ?? null,
      leadingCandidateId: tally?.leaderId ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/unions/[id]/leader/vote:${auth.user.userId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, voteSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid union ID");
    }

    const db = await getDb();
    const character = await getCharacterByUserId(db, auth.user.userId);
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const union = await unionsCollection(db).findOne({ _id: new ObjectId(id) });
    if (!union) {
      return errorResponse(404, "Union not found");
    }

    const result = await voteUnionLeader(
      db,
      character,
      union,
      new ObjectId(parsed.data.candidateCharacterId)
    );
    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    return NextResponse.json({
      success: true,
      pendingLeaderCharacterId: result.pendingLeaderCharacterId,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
