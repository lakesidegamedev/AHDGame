/**
 * GET /api/congress/cabinet-nominations/[id] — Single cabinet nomination for detail page
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { getCabinetPositionById } from "@/lib/constants";
import {
  computeCabinetNominationBreakdown,
  computeCabinetNominationTally,
} from "@/lib/congress/governmentVoteBreakdown";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

// GET /api/congress/cabinet-nominations/[id] — Returns full detail for a single cabinet nomination including vote tallies.
// Auth: public
// Errors: 400, 404
export const GET = withNoStore(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    let nominationOid: ObjectId;
    try {
      nominationOid = new ObjectId(id);
    } catch {
      return errorResponse(400, "Invalid nomination ID");
    }

    const db = await getDb();
    const nomination = await cabinetNominationsCollection(db).findOne({ _id: nominationOid });

    if (!nomination) {
      return errorResponse(404, "Nomination not found");
    }

    const authUser = await getAuthUser();
    const myCharacter = authUser
      ? await charactersCollection(db).findOne(
          { userId: new ObjectId(authUser.userId) },
          { projection: { _id: 1 } }
        )
      : null;
    const senatorOfficial = myCharacter
      ? await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          officeType: "senate",
        })
      : null;
    const isSenator = !!senatorOfficial;
    const myCharId = myCharacter?._id.toString();
    const myVote = myCharId ? (nomination.votes?.[myCharId] ?? null) : null;
    const myWhippedFrom = myCharId ? (nomination.whippedFromVote?.[myCharId] ?? null) : null;

    const pos = getCabinetPositionById(nomination.positionId);

    // Fetch the nominee's sequentialId and countryId (fallback for legacy docs without countryId).
    // NPP nominees have no character doc, so skip the lookup for them.
    const nomineeChar = nomination.nomineeCharacterId
      ? await charactersCollection(db).findOne(
          { _id: nomination.nomineeCharacterId },
          { projection: { sequentialId: 1, countryId: 1 } }
        )
      : null;
    const nomineeSequentialId = nomineeChar?.sequentialId;
    const countryId = nomination.countryId ?? nomineeChar?.countryId ?? "US";

    // While voting is open, recompute the tally from the current senate seats so
    // the page can never show more votes than seats (de-seated / cross-country
    // NPP keys carry no weight). Once closed, trust the stored final tally —
    // the resolver reconciled it at close time.
    const hasVotes = !!nomination.votes && Object.keys(nomination.votes).length > 0;
    const [tally, breakdown] = await Promise.all([
      nomination.status === "active"
        ? computeCabinetNominationTally(db, countryId, nomination.votes)
        : Promise.resolve({
            votesFor: nomination.votesFor ?? 0,
            votesAgainst: nomination.votesAgainst ?? 0,
            votesAbstain: nomination.votesAbstain ?? 0,
          }),
      hasVotes && typeof computeCabinetNominationBreakdown === "function"
        ? computeCabinetNominationBreakdown(
            db,
            countryId,
            nomination.votes,
            nomination.status === "active"
          )
        : Promise.resolve({ voteByParty: [], voters: [] }),
    ]);

    return NextResponse.json({
      id: nomination._id.toString(),
      countryId,
      positionId: nomination.positionId,
      positionName: pos?.name ?? nomination.positionId,
      nomineeCharacterId: nomination.nomineeCharacterId?.toString() ?? null,
      nomineeNppId: nomination.nomineeNppId?.toString() ?? null,
      nomineeMode: nomination.nomineeMode ?? "character",
      nomineeSequentialId,
      nomineeCharacterName: nomination.nomineeCharacterName,
      nomineeParty: nomination.nomineeParty,
      proposedByPresidentName: nomination.proposedByPresidentName ?? "President",
      status: nomination.status,
      votesFor: tally.votesFor,
      votesAgainst: tally.votesAgainst,
      votesAbstain: tally.votesAbstain,
      voteByParty: breakdown.voteByParty,
      voters: breakdown.voters,
      votingEndsAt: nomination.votingEndsAt?.toISOString() ?? null,
      votingEndsOnTurn: nomination.votingEndsOnTurn ?? null,
      proposedAt: nomination.proposedAt?.toISOString() ?? new Date().toISOString(),
      myVote,
      myWhippedFrom,
      isSenator,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
