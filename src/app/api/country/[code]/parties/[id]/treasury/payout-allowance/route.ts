import { withNoStore } from "@/lib/api/withNoStore";
import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isSameCountry } from "@/lib/api/sameCountry";
import { parseObjectId } from "@/lib/utils/objectId";
import { isPartyOfficer } from "@/lib/parties/pendingTreasuryTransactions";
import { getPlayerPayoutThisTurn } from "@/lib/treasury/payoutCap";
import { countDistinctOfficers, getEffectivePlayerPayoutCap } from "@/lib/treasury/payoutCapValues";
import { getGameTime } from "@/lib/time/gameTime";
import { charactersCollection } from "@/lib/db/repositories/characters";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

const querySchema = z.object({
  /** Omit to ask about yourself, which is the Request Funds case. */
  characterId: z.string().min(1).optional(),
});

// GET /api/country/[code]/parties/[id]/treasury/payout-allowance
//     ?characterId=<id>   (omit for your own)
//
// How much more party money one member may receive this turn: the country's
// per-player cap, what they have already drawn, and the difference. Drives the
// readouts on Send to Member and Request Funds, so the number shown is the
// number enforced by `checkPlayerPayoutCap` (combined across national treasury,
// every state party and every caucus).
//
// Auth: requireAuthWithCharacter. A member may ask about THEMSELVES. Asking
// about anyone else requires an officer seat on this party AND that the subject
// is a member of it, matching the send route this figure serves, so no one can
// read another player's treasury intake or a rival party's.
// Errors: 400, 401, 403, 404, 429
async function handleGET(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const { user } = authResult;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/treasury/payout-allowance:${user.userId}`,
      60,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const raw = new URL(request.url).searchParams.get("characterId");
    const parsed = querySchema.safeParse(raw == null ? {} : { characterId: raw });
    if (!parsed.success) {
      return errorResponse(400, "Invalid characterId");
    }
    const targetId =
      parsed.data.characterId == null ? user.character._id : parseObjectId(parsed.data.characterId);
    if (!targetId) {
      return errorResponse(400, "Invalid character ID");
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) {
      return errorResponse(404, "Party not found");
    }
    if (!isSameCountry(user.character, { countryId })) {
      return errorResponse(403, "Not authorized");
    }

    const isSelf = user.character._id.equals(targetId);
    if (!isSelf) {
      if (!isPartyOfficer(party, user.character._id)) {
        return errorResponse(403, "Only an officer can read another member's payout allowance.");
      }
      // Scoped to this party's own members, matching the send route this
      // figure exists to serve. Without it an officer could read the
      // treasury intake of anyone in the country, rival parties included,
      // which is a good deal more than pricing a payment needs.
      const target = await charactersCollection(db).findOne(
        { _id: targetId },
        { projection: { party: 1, countryId: 1 } }
      );
      if (!target) {
        return errorResponse(404, "Character not found");
      }
      if (target.party !== String(party.sequentialId) || !isSameCountry(target, { countryId })) {
        return errorResponse(400, "Character is not a member of this party");
      }
    }

    const { currentTurn } = await getGameTime();
    const seatedOfficers = countDistinctOfficers([
      party.chairId?.toString(),
      party.viceChairId?.toString(),
      party.treasurerId?.toString(),
    ]);
    const cap = getEffectivePlayerPayoutCap(countryId, seatedOfficers);
    const used = await getPlayerPayoutThisTurn(db, targetId, countryId, currentTurn);

    return NextResponse.json({
      characterId: targetId.toString(),
      cap,
      used,
      remaining: Math.max(0, cap - used),
      // Sent so the cards can explain WHY the ceiling is what it is
      // rather than just printing a number that changes when a seat is
      // filled or vacated.
      seatedOfficers,
      currentTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(async (request: Request, context: RouteParams) => {
  const response = await handleGET(request, context);
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return response;
});
