/**
 * GET /api/congress/fomc-nominations — Active Federal Reserve (FOMC) nominations
 * awaiting Senate confirmation.
 *
 * Mirrors /api/congress/cabinet-nominations and /api/congress/scotus-nominations
 * so the Senate Bills tab can list Federal Reserve confirmations the same way it
 * lists cabinet and Justice ones. Without this route the nomination exists in
 * `fomcNominations` and blocks a re-submission, but never reaches the page.
 */
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError } from "@/lib/api/errors";
import { loadNominationPeople } from "@/lib/congress/nominationPeople";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import type { CountryId } from "@/lib/constants/countries";

// GET /api/congress/fomc-nominations — Returns all active FOMC nominations with the current user's vote status.
// Auth: public
// Errors: 400
export const GET = withNoStore(async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();
    const countryId = "US" as CountryId;

    const activeNominations = await fomcNominationsCollection(db)
      .find({ status: "active", countryId })
      .sort({ proposedAt: -1 })
      .toArray();

    const myCharacter = authUser
      ? await charactersCollection(db).findOne(
          { userId: new ObjectId(authUser.userId) },
          // Only the id is used: it keys the viewer's ballot and senator lookup.
          { projection: { _id: 1 } }
        )
      : null;

    const senatorOfficial = myCharacter
      ? await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          officeType: "senate",
          countryId,
        })
      : null;

    const isSenator = !!senatorOfficial;
    const myCharId = myCharacter?._id.toString();

    // Seat names live on the bank's board; a nomination only carries the seatId.
    const board =
      activeNominations.length > 0
        ? ((
            await centralBanksCollection(db).findOne(
              { countryId },
              { projection: { fomcBoard: 1 } }
            )
          )?.fomcBoard ?? [])
        : [];
    const seatIds = board.map((seat) => seat.seatId);

    const people = await loadNominationPeople(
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
    );

    const nominations = activeNominations.map((n, i) => {
      const seatIndex = seatIds.indexOf(n.seatId);
      const seatLabel = seatIndex >= 0 ? `Seat ${seatIndex + 1}` : n.seatId;
      return {
        id: n._id.toString(),
        kind: "fomc" as const,
        seatId: n.seatId,
        makeChair: n.makeChair === true,
        // The chair seat is what players actually wait on: label it, never "seat-1".
        positionName:
          n.makeChair === true ? "Federal Reserve Chair" : `Federal Reserve, ${seatLabel}`,
        nomineeCharacterId: n.nomineeCharacterId?.toString() ?? null,
        nomineeNppId: n.nomineeNppId?.toString() ?? null,
        nomineeMode: n.occupantType === "npp" ? "npp" : "character",
        nomineeCharacterName: n.nomineeName,
        nomineeParty: n.nomineeParty ?? null,
        proposedByPresidentName: n.proposedByPresidentName ?? "President",
        nominee: people[i].nominee,
        nominator: people[i].nominator,
        status: n.status,
        votesFor: n.votesFor ?? 0,
        votesAgainst: n.votesAgainst ?? 0,
        votesAbstain: n.votesAbstain ?? 0,
        // FOMC confirmations close on a turn boundary, not a wall-clock date.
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
