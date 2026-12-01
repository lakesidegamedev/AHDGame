import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { loadCaucusAffiliations } from "@/lib/caucus/affiliations";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country code");
    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) return errorResponse(404, "Party not found");
    const partyId = String(party.sequentialId);
    const [characters, npps] = await Promise.all([
      charactersCollection(db)
        .find(
          { countryId, party: partyId, factionId: { $ne: null } },
          { projection: { _id: 1, factionId: 1 } }
        )
        .toArray(),
      nppsCollection(db)
        .find(
          { countryId, party: partyId, retiredAt: null, factionId: { $ne: null } },
          { projection: { _id: 1, factionId: 1 } }
        )
        .toArray(),
    ]);
    const affiliations = await loadCaucusAffiliations(db, countryId, partyId, [
      ...characters.map((c) => ({
        id: c._id,
        factionId: c.factionId,
        memberType: "character" as const,
      })),
      ...npps.map((n) => ({ id: n._id, factionId: n.factionId, memberType: "npp" as const })),
    ]);
    return NextResponse.json(
      { affiliations: Object.fromEntries(affiliations) },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
