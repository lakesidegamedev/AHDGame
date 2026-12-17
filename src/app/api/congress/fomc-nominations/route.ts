/**
 * GET /api/congress/fomc-nominations — Active Federal Reserve (FOMC) nominations
 * awaiting Senate confirmation, or full single-nomination detail when `?id=<id>`
 * is supplied for the Senate confirmation voting view.
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { loadNominationPeople } from "@/lib/congress/nominationPeople";
import {
  computeCabinetNominationBreakdown,
  computeCabinetNominationTallies,
  computeCabinetNominationTally,
} from "@/lib/congress/governmentVoteBreakdown";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import type { CountryId } from "@/lib/constants/countries";
import type { FomcSeat } from "@/lib/db/types/centralBank";

function formatFomcPositionName(
  seatId: string,
  makeChair: boolean | undefined,
  board: readonly Pick<FomcSeat, "seatId" | "isChair">[]
): string {
  const seatIndex = board.findIndex((seat) => seat.seatId === seatId);
  const isChair = makeChair === true || (seatIndex >= 0 && board[seatIndex]?.isChair === true);
  if (isChair) return "Federal Reserve Chair";
  const seatLabel = seatIndex >= 0 ? `Seat ${seatIndex + 1}` : seatId;
  return `Federal Reserve, ${seatLabel}`;
}

// GET /api/congress/fomc-nominations — List active FOMC nominations or fetch one by `?id=`.
// Auth: public
// Errors: 400, 404
export const GET = withNoStore(async function GET(request?: Request) {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();
    const idParam = request ? new URL(request.url).searchParams.get("id") : null;

    const myCharacter = authUser ? await getCharacterByUserId(db, authUser.userId) : null;
    const myCharId = myCharacter?._id.toString();

    if (idParam) {
      let nominationOid: ObjectId;
      try {
        nominationOid = new ObjectId(idParam);
      } catch {
        return errorResponse(400, "Invalid nomination ID");
      }

      const nomination = await fomcNominationsCollection(db).findOne({ _id: nominationOid });
      if (!nomination) {
        return errorResponse(404, "Nomination not found");
      }

      const countryId = (nomination.countryId ?? "US") as CountryId;
      const [senatorOfficial, bank, nomineeChar] = await Promise.all([
        myCharacter
          ? electedOfficialsCollection(db).findOne({
              characterId: myCharacter._id,
              officeType: "senate",
              countryId,
            })
          : Promise.resolve(null),
        centralBanksCollection(db).findOne(
          { _id: nomination.bankId },
          { projection: { fomcBoard: 1 } }
        ),
        nomination.nomineeCharacterId
          ? charactersCollection(db).findOne(
              { _id: nomination.nomineeCharacterId },
              { projection: { sequentialId: 1 } }
            )
          : Promise.resolve(null),
      ]);

      const board = bank?.fomcBoard ?? [];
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

      const isChair =
        nomination.makeChair === true ||
        board.some((seat) => seat.seatId === nomination.seatId && seat.isChair);

      return NextResponse.json({
        id: nomination._id.toString(),
        kind: "fomc" as const,
        countryId,
        seatId: nomination.seatId,
        makeChair: isChair,
        alignment: nomination.alignment,
        effectiveTurn: nomination.effectiveTurn ?? null,
        positionName: formatFomcPositionName(nomination.seatId, nomination.makeChair, board),
        nomineeCharacterId: nomination.nomineeCharacterId?.toString() ?? null,
        nomineeNppId: nomination.nomineeNppId?.toString() ?? null,
        nomineeMode: nomination.occupantType === "npp" ? "npp" : "character",
        nomineeSequentialId: nomineeChar?.sequentialId,
        nomineeCharacterName: nomination.nomineeName,
        nomineeParty: nomination.nomineeParty ?? null,
        proposedByPresidentName: nomination.proposedByPresidentName ?? "President",
        status: nomination.status,
        votesFor: tally.votesFor,
        votesAgainst: tally.votesAgainst,
        votesAbstain: tally.votesAbstain,
        voteByParty: breakdown.voteByParty,
        voters: breakdown.voters,
        votingEndsAt: null,
        votingEndsOnTurn: nomination.votingEndsOnTurn ?? null,
        proposedAt: nomination.proposedAt?.toISOString() ?? new Date().toISOString(),
        myVote: myCharId ? (nomination.votes?.[myCharId] ?? null) : null,
        myWhippedFrom: myCharId ? (nomination.whippedFromVote?.[myCharId] ?? null) : null,
        isSenator: !!senatorOfficial,
      });
    }

    const countryId = "US" as CountryId;

    const activeNominations = await fomcNominationsCollection(db)
      .find({ status: "active", countryId })
      .sort({ proposedAt: -1 })
      .toArray();

    const senatorOfficial = myCharacter
      ? await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          officeType: "senate",
          countryId,
        })
      : null;

    const isSenator = !!senatorOfficial;

    const [bank, tallies, people] = await Promise.all([
      activeNominations.length > 0
        ? centralBanksCollection(db).findOne({ countryId }, { projection: { fomcBoard: 1 } })
        : Promise.resolve(null),
      activeNominations.length > 0
        ? computeCabinetNominationTallies(db, countryId, activeNominations)
        : Promise.resolve(new Map()),
      loadNominationPeople(
        db,
        countryId,
        activeNominations.map((n) => ({
          nomineeMode: n.occupantType === "npp" ? ("npp" as const) : ("character" as const),
          nomineeCharacterId: n.nomineeCharacterId,
          nomineeNppId: n.nomineeNppId,
          nomineeName: n.nomineeName,
          nomineeParty: n.nomineeParty,
          proposedByPresidentId: n.proposedByPresidentId,
          proposedByPresidentName: n.proposedByPresidentName,
        }))
      ),
    ]);

    const board = bank?.fomcBoard ?? [];

    const nominations = activeNominations.map((n, i) => {
      const tally = tallies.get(n._id.toString());
      return {
        id: n._id.toString(),
        kind: "fomc" as const,
        seatId: n.seatId,
        makeChair: n.makeChair === true,
        alignment: n.alignment,
        positionName: formatFomcPositionName(n.seatId, n.makeChair, board),
        nomineeCharacterId: n.nomineeCharacterId?.toString() ?? null,
        nomineeNppId: n.nomineeNppId?.toString() ?? null,
        nomineeMode: n.occupantType === "npp" ? "npp" : "character",
        nomineeCharacterName: n.nomineeName,
        nomineeParty: n.nomineeParty ?? null,
        proposedByPresidentName: n.proposedByPresidentName ?? "President",
        nominee: people[i].nominee,
        nominator: people[i].nominator,
        status: n.status,
        votesFor: tally?.votesFor ?? n.votesFor ?? 0,
        votesAgainst: tally?.votesAgainst ?? n.votesAgainst ?? 0,
        votesAbstain: tally?.votesAbstain ?? n.votesAbstain ?? 0,
        votingEndsAt: null,
        votingEndsOnTurn: n.votingEndsOnTurn ?? null,
        proposedAt: n.proposedAt?.toISOString() ?? new Date().toISOString(),
        myVote: myCharId ? (n.votes?.[myCharId] ?? null) : null,
      };
    });

    return NextResponse.json({ nominations, isSenator });
  } catch (error) {
    return handleRouteError(error);
  }
});
