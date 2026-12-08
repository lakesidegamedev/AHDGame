/**
 * GET /api/whitehouse/cabinet/characters — Player characters for nomination dropdown (President only)
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";

// GET /api/whitehouse/cabinet/characters — Returns US player characters for the cabinet nomination dropdown (President only).
// Auth: requireBasicAuth
// Errors: 400, 401, 403
export async function GET(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }

    const db = await getDb();

    const presidentOfficial = await electedOfficialsCollection(db).findOne({
      countryId,
      officeType: "president",
      characterId: { $ne: null },
    });
    if (!presidentOfficial?.characterId) {
      return errorResponse(400, "No President in office");
    }

    const myCharacter = await charactersCollection(db).findOne({
      userId: new ObjectId(authUser.userId),
    });
    if (!myCharacter || !presidentOfficial.characterId.equals(myCharacter._id)) {
      return errorResponse(403, "Only the President can nominate cabinet members");
    }

    // Only same-country characters can be nominated to this cabinet.
    // Same-country NPPs are listed alongside so the President can nominate
    // either kind. Follows the nomineeMode pattern on CabinetNomination.
    const [characters, npps] = await Promise.all([
      charactersCollection(db)
        .find({ userId: { $exists: true }, countryId })
        .project({ _id: 1, name: 1, party: 1, homeState: 1, currentOffice: 1 })
        .sort({ name: 1 })
        .toArray(),
      nppsCollection(db)
        .find({ $or: [{ countryId }, { countryId: { $exists: false } }] })
        .project({ _id: 1, name: 1, party: 1, homeState: 1, currentOffice: 1 })
        .sort({ name: 1 })
        .toArray(),
    ]);

    return NextResponse.json({
      characters: characters.map((c) => ({
        _id: c._id.toString(),
        name: c.name,
        party: c.party,
        homeState: c.homeState,
        currentOffice: c.currentOffice,
      })),
      npps: npps.map((n) => ({
        _id: n._id.toString(),
        name: n.name,
        party: n.party,
        homeState: n.homeState,
        currentOffice: n.currentOffice,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
