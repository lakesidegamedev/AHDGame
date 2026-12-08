/**
 * GET /api/congress/fomc-nominations — Active FOMC nominations for Senate voting
 *
 * The Senate confirms the Fed chair and the governor seats, but the legislature
 * list only ever fetched cabinet and SCOTUS nominations. A live chair nomination
 * therefore sat in `fomcNominations` while the Senate page showed nothing, and
 * the next attempt to nominate failed with "already before the Senate". This
 * route mirrors /api/congress/cabinet-nominations so the list can show it.
 *
 * FOMC votes run on the turn clock rather than wall-clock time, so the response
 * carries `votingEndsOnTurn` plus the current turn instead of `votingEndsAt`.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError } from "@/lib/api/errors";
import { getGameTime } from "@/lib/time/gameTime";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { FomcNomination } from "@/lib/db/types/centralBank";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { loadNominationPeople } from "@/lib/congress/nominationPeople";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

/** US-only, matching the cabinet and SCOTUS lists the Senate page already merges. */
const NOMINATION_COUNTRY: CountryId = "US";

/**
 * The Senate sees an office, not a seat id: the country's chair title, or a
 * governor seat numbered out of `seat-N`.
 */
function officeName(nomination: Pick<FomcNomination, "seatId" | "makeChair">): string {
  const bank = COUNTRY_CONFIGS[NOMINATION_COUNTRY]?.centralBank;
  if (nomination.makeChair) return bank?.chairTitle ?? "Central bank chair";
  const seat = /\d+/.exec(nomination.seatId ?? "")?.[0];
  const label = bank?.abbreviation ?? "Central bank";
  return seat ? `${label} Governor, Seat ${seat}` : `${label} Governor`;
}

// GET /api/congress/fomc-nominations — Returns all active FOMC nominations with the current user's vote status.
// Auth: public
// Errors: 400
export const GET = withNoStore(async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();

    const activeNominations = await fomcNominationsCollection(db)
      .find({ status: "active", countryId: NOMINATION_COUNTRY })
      .sort({ proposedAt: -1 })
      .toArray();

    // Only the id is needed: the vote key and the senator lookup both key on it.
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
          countryId: NOMINATION_COUNTRY,
        })
      : null;

    const isSenator = !!senatorOfficial;
    const myCharId = myCharacter?._id.toString();
    const { currentTurn } = await getGameTime();

    const people = await loadNominationPeople(
      db,
      NOMINATION_COUNTRY,
      activeNominations.map((n) => ({
        nomineeMode: n.occupantType === "npp" ? ("npp" as const) : ("character" as const),
        nomineeCharacterId: n.nomineeCharacterId,
        nomineeNppId: n.nomineeNppId,
        nomineeName: n.nomineeName,
        nomineeParty: n.nomineeParty,
        proposedByPresidentId: n.proposedByPresidentId,
        proposedByPresidentName: n.proposedByPresidentName,
      }))
    );

    const nominations = await Promise.all(
      activeNominations.map(async (n, i) => {
        // Seat-weighted re-tally, same as the cabinet list: the stored counters
        // can outrun the current Senate when seats turn over mid-vote.
        const tally = await computeCabinetNominationTally(db, NOMINATION_COUNTRY, n.votes);
        return {
          id: n._id.toString(),
          countryCode: NOMINATION_COUNTRY.toLowerCase(),
          positionName: officeName(n),
          seatId: n.seatId,
          makeChair: !!n.makeChair,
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
          // Turn-based deadline: FOMC votes have no wall-clock close.
          votingEndsAt: null,
          votingEndsOnTurn: n.votingEndsOnTurn ?? null,
          currentTurn,
          proposedAt: n.proposedAt?.toISOString() ?? new Date().toISOString(),
          myVote: myCharId ? (n.votes?.[myCharId] ?? null) : null,
        };
      })
    );

    return NextResponse.json({ nominations, isSenator, currentTurn });
  } catch (error) {
    return handleRouteError(error);
  }
});
