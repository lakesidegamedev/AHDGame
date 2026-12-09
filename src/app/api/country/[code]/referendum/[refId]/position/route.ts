import { hostsSovereigntyReferendums } from "@/lib/referendum/rules/sovereigntyRegions";
import { z } from "zod";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { canDeclarePartyPosition } from "@/lib/parties/access";
import { declarePartyPosition, withdrawPartyPosition } from "@/lib/referendum/partyPositions";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

// POST /api/country/[code]/referendum/[refId]/position
// Auth: requireHumanSessionWithCharacter; must be the acting party's regional or
//   national Chair/Vice (canDeclarePartyPosition). Declares/withdraws the party's
//   public stance during the campaign. UK-only. Errors: 400, 401, 403, 404.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; refId: string }> }
) {
  try {
    const { code, refId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    if (!hostsSovereigntyReferendums(countryId)) {
      return errorResponse(400, "This country holds no sovereignty referendums.");
    }

    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(
      request,
      z.object({
        action: z.union([z.literal("declare"), z.literal("withdraw")]),
        side: z.union([z.literal("yes"), z.literal("no")]).optional(),
      })
    );
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    if (parsed.data.action === "declare" && !parsed.data.side) {
      return errorResponse(400, "Pick a side.");
    }

    if (!ObjectId.isValid(refId)) return errorResponse(400, "Invalid referendum ID.");
    const db = await getDb();
    const ref = await getReferendumCollection(db).findOne({ _id: new ObjectId(refId) });
    if (!ref) return errorResponse(404, "Referendum not found.");

    const partyId = auth.user.character.party ?? null;
    if (!partyId) {
      return errorResponse(400, "You are not in a party.");
    }
    const [partyDoc, stateParty] = await Promise.all([
      politicalPartiesCollection(db).findOne(
        { countryId, sequentialId: Number(partyId) },
        { projection: { abbreviation: 1, chairId: 1, viceChairId: 1, treasurerId: 1 } }
      ),
      statePartyOrgCollection(db).findOne({
        countryId,
        stateId: ref.regionId,
        partyId: String(partyId),
      }),
    ]);
    if (!partyDoc) {
      return errorResponse(400, "Party not found.");
    }
    if (!canDeclarePartyPosition(partyDoc, stateParty, auth.user)) {
      return errorResponse(403, "Only a party Chair or Vice-chair may declare a position.");
    }

    const turn = await getCurrentTurn(db);
    const actorName = partyDoc.abbreviation;
    const result =
      parsed.data.action === "withdraw"
        ? await withdrawPartyPosition(db, {
            referendumId: refId,
            partyId: String(partyId),
            turn,
            actorName,
          })
        : await declarePartyPosition(db, {
            referendumId: refId,
            partyId: String(partyId),
            side: parsed.data.side!,
            declaredByCharacterId: auth.user.character._id,
            turn,
            actorName,
          });
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}
