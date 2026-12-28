/**
 * GET /api/whitehouse/scotus - Court composition, pending nominations, viewer status.
 *
 * Presentation-layer read for the SCOTUS UI that mirrors the shape of
 * GET /api/whitehouse/cabinet (positions + nominations + isPresident/isSenator)
 * so the nomination/confirmation UI can reuse the same page conventions.
 * Reuses `getScotusComposition` for the per-seat summary; adds a lightweight
 * raw-seat lookup only to resolve `isJustice`/`mySeatNumber` for the viewer,
 * since that summary intentionally omits `justiceCharacterId`.
 */
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth"; // Optional auth — anyone can view; only players see president/senator/justice status.
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { getScotusComposition } from "@/lib/scotus/queries";
import { getGameState } from "@/lib/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";

// GET /api/whitehouse/scotus: 9-seat composition, active nominations, and caller's president/senator/justice status. Country-scoped via ?country= (default US); SCOTUS is US-only, other countries return an empty shell.
// Auth: public
// Errors: 400
export async function GET(request: Request) {
  try {
    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    if (!countryHasFeature("supremeCourtDocket", countryId)) {
      return NextResponse.json({
        seats: [],
        nominations: [],
        isPresident: false,
        isSenator: false,
        isJustice: false,
        mySeatNumber: null,
      });
    }

    const db = await getDb();
    const authUser = await getAuthUser().catch(() => null);

    const [seats, rawSeats, nominations, presidentOfficial, myCharacter, gameState] =
      await Promise.all([
        getScotusComposition(db, countryId),
        supremeCourtSeatsCollection(db)
          .find({ countryId }, { projection: { seatNumber: 1, justiceCharacterId: 1 } })
          .toArray(),
        scotusNominationsCollection(db)
          .find({ countryId, status: "active" })
          .sort({ proposedAt: -1 })
          .toArray(),
        electedOfficialsCollection(db).findOne({
          countryId,
          officeType: "president",
          characterId: { $ne: null },
        }),
        authUser
          ? charactersCollection(db).findOne(
              { userId: new ObjectId(authUser.userId) },
              { projection: { _id: 1 } }
            )
          : Promise.resolve(null),
        getGameState(db),
      ]);

    const senatorOfficial = myCharacter
      ? await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          countryId,
          officeType: "senate",
        })
      : null;

    const isPresident =
      !!presidentOfficial?.characterId &&
      !!myCharacter &&
      presidentOfficial.characterId.equals(myCharacter._id);
    const isSenator = !!senatorOfficial;

    const mySeat = myCharacter
      ? rawSeats.find((s) => s.justiceCharacterId && s.justiceCharacterId.equals(myCharacter._id))
      : undefined;

    const myCharId = myCharacter?._id.toString();
    const nominationRows = nominations.map((n) => ({
      id: n._id.toString(),
      seatNumber: n.seatNumber,
      nomineeMode: n.nomineeMode,
      nomineeName: n.nomineeName,
      nomineeParty: n.nomineeParty ?? null,
      status: n.status,
      votesFor: n.votesFor,
      votesAgainst: n.votesAgainst,
      votesAbstain: n.votesAbstain,
      votingEndsAt: n.votingEndsAt?.toISOString() ?? null,
      myVote: myCharId ? (n.votes?.[myCharId] ?? null) : null,
    }));

    return NextResponse.json({
      seats,
      nominations: nominationRows,
      isPresident,
      isSenator,
      isJustice: !!mySeat,
      mySeatNumber: mySeat?.seatNumber ?? null,
      rpMode: gameState?.regionMode === "rp",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
