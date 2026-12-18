import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import type { NPP, NPPDisplay } from "@/lib/db/types/npp";
import { getMyActiveNppDeals } from "@/lib/npps/commands/deals";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { nppsCollection } from "@/lib/db/repositories/npps";

/**
 * Convert NPP to display format
 */
function toNPPDisplay(
  npp: Pick<
    NPP,
    "_id" | "name" | "party" | "homeState" | "currentOffice" | "politicalInfluence" | "favorability"
  >
): NPPDisplay {
  return {
    id: npp._id.toString(),
    name: npp.name,
    party: npp.party,
    homeState: npp.homeState,
    currentOffice: npp.currentOffice ? getOfficeLabel(npp.currentOffice) : "None",
    politicalInfluence: npp.politicalInfluence || 0,
    favorability: npp.favorability,
    isNPP: true,
  };
}

// GET /api/npps — Returns a paginated list of active NPPs with optional state, party, and office filters
// Auth: public
// Errors: (none)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get("view") === "my-deals") {
      const auth = await requireAuthWithCharacter();
      if (!auth.ok) return auth.response;
      const db = await getDb();
      const countryId = (auth.user.character.countryId ?? "US") as CountryId;
      const result = await getMyActiveNppDeals(db, {
        characterId: auth.user.character._id,
        countryId,
      });
      return NextResponse.json(result, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    const authUser = await getAuthUser();
    const isAdmin = authUser?.isAdmin === true;
    const enabledCountries = isAdmin ? undefined : await getEnabledCountryIds();

    const state = searchParams.get("state");
    const party = searchParams.get("party");
    const hasOffice = searchParams.get("hasOffice");
    const limit = parseInt(searchParams.get("limit") || "100", 10);
    const offset = parseInt(searchParams.get("offset") || "0", 10);

    const db = await getDb();

    // Build query
    const query: Record<string, unknown> = { retiredAt: null };
    if (enabledCountries) {
      query.countryId = { $in: enabledCountries };
    }

    if (state) {
      query.homeState = state.toUpperCase();
    }

    if (party) {
      query.party = party.toLowerCase();
    }

    if (hasOffice === "true") {
      query.currentOffice = { $ne: null };
    }

    // Get total count for pagination
    const total = await nppsCollection(db).countDocuments(query);

    // Fetch NPPs
    const npps = await nppsCollection(db)
      .find(query, {
        projection: {
          _id: 1,
          name: 1,
          party: 1,
          homeState: 1,
          "currentOffice.type": 1,
          "currentOffice.state": 1,
          "currentOffice.seatsHeld": 1,
          "currentOffice.senateClass": 1,
          "currentOffice.constituency": 1,
          "currentOffice.chamberClass": 1,
          "currentOffice.positionId": 1,
          politicalInfluence: 1,
          favorability: 1,
        },
      })
      .sort({ politicalInfluence: -1, name: 1 })
      .skip(offset)
      .limit(limit)
      .toArray();

    const nppDisplays = npps.map(toNPPDisplay);

    return NextResponse.json({
      npps: nppDisplays,
      total,
      limit,
      offset,
      hasMore: offset + npps.length < total,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
