/**
 * GET /api/congress/cabinet-nominations — Active cabinet nominations for Senate voting
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError } from "@/lib/api/errors";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { getCabinetPositionById } from "@/lib/constants";
import { isDirectAppointmentSeat } from "@/lib/constants/cabinetMechanics";
import { computeCabinetNominationTallies } from "@/lib/congress/governmentVoteBreakdown";
import { loadNominationPeople } from "@/lib/congress/nominationPeople";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

// GET /api/congress/cabinet-nominations — Returns all active cabinet nominations with the current user's vote status.
// Auth: public
// Errors: 400
export const GET = withNoStore(async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();

    // A seat filled without a Senate vote (Chief of Staff) is never on the ballot.
    const activeNominations = (
      await cabinetNominationsCollection(db)
        .find({ status: "active", countryId: "US" })
        .sort({ proposedAt: -1 })
        .toArray()
    ).filter((n) => !isDirectAppointmentSeat("US", n.positionId));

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
          countryId: "US",
        })
      : null;

    const isSenator = !!senatorOfficial;
    const myCharId = myCharacter?._id.toString();

    const talliesById = await computeCabinetNominationTallies(
      db,
      "US",
      activeNominations.map(({ _id, votes }) => ({ _id, votes }))
    );
    const people = await loadNominationPeople(
      db,
      "US",
      activeNominations.map((n) => ({ ...n, nomineeName: n.nomineeCharacterName }))
    );
    const nominations = activeNominations.map((n, i) => {
      const pos = getCabinetPositionById(n.positionId);
      const myVote = myCharId ? (n.votes?.[myCharId] ?? null) : null;
      // These are all active US nominations — recompute the seat-weighted
      // tally so the list can never show more votes than senate seats.
      const tally = talliesById.get(n._id.toString()) ?? {
        votesFor: 0,
        votesAgainst: 0,
        votesAbstain: 0,
      };
      return {
        id: n._id.toString(),
        positionId: n.positionId,
        positionName: pos?.name ?? n.positionId,
        nomineeCharacterId: n.nomineeCharacterId?.toString() ?? null,
        nomineeNppId: n.nomineeNppId?.toString() ?? null,
        nomineeMode: n.nomineeMode ?? "character",
        nomineeCharacterName: n.nomineeCharacterName,
        nomineeParty: n.nomineeParty,
        proposedByPresidentName: n.proposedByPresidentName ?? "President",
        nominee: people[i].nominee,
        nominator: people[i].nominator,
        status: n.status,
        votesFor: tally.votesFor,
        votesAgainst: tally.votesAgainst,
        votesAbstain: tally.votesAbstain,
        votingEndsAt: n.votingEndsAt?.toISOString() ?? null,
        proposedAt: n.proposedAt?.toISOString() ?? new Date().toISOString(),
        myVote,
      };
    });

    return NextResponse.json({
      nominations,
      isSenator,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
