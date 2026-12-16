/**
 * GET /api/congress/scotus-nominations/[id] — Single SCOTUS nomination for detail page
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { ScotusNomination } from "@/lib/db/types/scotus";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";

// GET /api/congress/scotus-nominations/[id] — Returns full detail for a single SCOTUS nomination including vote tallies.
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
    const nomination = await scotusNominationsCollection(db).findOne({ _id: nominationOid });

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
          countryId: nomination.countryId ?? "US",
        })
      : null;
    const isSenator = !!senatorOfficial;
    const myCharId = myCharacter?._id.toString();
    const myVote = myCharId ? (nomination.votes?.[myCharId] ?? null) : null;
    const myWhippedFrom = myCharId ? (nomination.whippedFromVote?.[myCharId] ?? null) : null;

    const nomineeChar =
      nomination.nomineeCharacterId != null
        ? await charactersCollection(db).findOne(
            { _id: nomination.nomineeCharacterId },
            { projection: { sequentialId: 1, countryId: 1 } }
          )
        : null;
    const countryId = nomination.countryId ?? nomineeChar?.countryId ?? "US";

    const tally =
      nomination.status === "active"
        ? await computeCabinetNominationTally(db, countryId, nomination.votes)
        : {
            votesFor: nomination.votesFor ?? 0,
            votesAgainst: nomination.votesAgainst ?? 0,
            votesAbstain: nomination.votesAbstain ?? 0,
          };

    return NextResponse.json({
      id: nomination._id.toString(),
      kind: "scotus" as const,
      countryId,
      seatNumber: nomination.seatNumber,
      positionName: `Supreme Court Seat #${nomination.seatNumber}`,
      nomineeMode: nomination.nomineeMode,
      nomineeCharacterId: nomination.nomineeCharacterId?.toString() ?? null,
      nomineeSequentialId: nomineeChar?.sequentialId,
      nomineeCharacterName: nomination.nomineeName,
      nomineeParty: nomination.nomineeParty,
      proposedByPresidentName: nomination.proposedByPresidentName ?? "President",
      status: nomination.status,
      votesFor: tally.votesFor,
      votesAgainst: tally.votesAgainst,
      votesAbstain: tally.votesAbstain,
      votingEndsAt: nomination.votingEndsAt?.toISOString() ?? null,
      proposedAt: nomination.proposedAt?.toISOString() ?? new Date().toISOString(),
      myVote,
      myWhippedFrom,
      isSenator,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
