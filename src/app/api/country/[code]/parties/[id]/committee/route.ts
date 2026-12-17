import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { parseJsonBody } from "@/lib/api/validate";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { PartyTerritoryError } from "@/lib/parties/territoryErrors";
import { expelNppBetweenTerms } from "@/lib/npp/party/expel";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { getDb } from "@/lib/mongodb";
import { getNationalCommitteeState } from "@/lib/parties/queries/leadership";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// GET /api/country/[code]/parties/[id]/committee - Return the shared national committee state.
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) return errorResponse(404, "Party not found");

    return NextResponse.json(await getNationalCommitteeState(db, party));
  } catch (error) {
    return handleRouteError(error);
  }
}

const expelSchema = z.object({
  action: z.literal("expelNpp"),
  nppId: z.string().refine((value) => ObjectId.isValid(value), "Invalid politician."),
});

// POST /api/country/[code]/parties/[id]/committee — National chair removes an NPP between terms.
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country code");
    const parsed = await parseJsonBody(request, expelSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const chair = auth.user.character;
    if ((chair.countryId ?? "US") !== countryId || chair.party !== String(parseInt(partyId, 10)))
      return errorResponse(403, "Only the national party chair can expel an NPP.");
    const db = await getDb();
    return await withPartyTerritoryMutation(
      db,
      [{ countryId, partyId }],
      () =>
        withAtomicEconomicCommand(db, async (db) => {
          const result = await expelNppBetweenTerms(db, {
            countryId,
            partyId,
            chair,
            nppId: new ObjectId(parsed.data.nppId),
            now: new Date(),
          });
          return result.ok
            ? NextResponse.json({ success: true, name: result.name })
            : errorResponse(result.status, result.error);
        }),
      chair
    );
  } catch (error) {
    if (error instanceof PartyTerritoryError) return errorResponse(409, error.message);
    return handleRouteError(error);
  }
}
