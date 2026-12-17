/**
 * GET /api/congress/scotus-nominations — Active SCOTUS nominations for Senate voting
 *
 * Mirrors /api/congress/cabinet-nominations so the Senate Bills tab can list
 * Justice confirmations the same way it lists cabinet confirmations.
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError } from "@/lib/api/errors";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { ScotusNomination } from "@/lib/db/types/scotus";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { loadNominationPeople } from "@/lib/congress/nominationPeople";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";

// GET /api/congress/scotus-nominations — Returns all active SCOTUS nominations with the current user's vote status.
// Auth: public
// Errors: 400
export const GET = withNoStore(async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();

    const activeNominations = await scotusNominationsCollection(db)
      .find({ status: "active", countryId: "US" })
      .sort({ proposedAt: -1 })
      .toArray();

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

    const people = await loadNominationPeople(db, "US", activeNominations);
    const nominations = await Promise.all(
      activeNominations.map(async (n, i) => {
        const myVote = myCharId ? (n.votes?.[myCharId] ?? null) : null;
        const tally = await computeCabinetNominationTally(db, n.countryId ?? "US", n.votes);
        return {
          id: n._id.toString(),
          kind: "scotus" as const,
          seatNumber: n.seatNumber,
          positionName: `Supreme Court Seat #${n.seatNumber}`,
          nomineeMode: n.nomineeMode,
          nomineeCharacterId: n.nomineeCharacterId?.toString() ?? null,
          nomineeCharacterName: n.nomineeName,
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
      })
    );

    return NextResponse.json({
      nominations,
      isSenator,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
