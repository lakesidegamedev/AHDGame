/**
 * POST /api/whitehouse/cabinet/resign — A cabinet member resigns their own seat.
 *
 * Authority is the holder, not the President: the caller must own the character
 * seated in positionId. Removing a member stays on the President-only fire flow.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";

const resignSchema = z.object({
  // positionId validated against the resolved country's positions in the handler.
  positionId: z.string().min(1, "positionId required"),
});

// Return the holder to the office their currentOffice pointed at before the
// cabinet seat only when it still names this seat. A presidential appointee
// usually keeps their legislative office here, so that row is left untouched.
const CABINET_OFFICE_TYPES = ["usCabinet", "ukCabinet", "parliamentaryCabinet", "deCabinet"];

// POST /api/whitehouse/cabinet/resign — A sitting cabinet member leaves their own seat.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 409, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(`api/whitehouse/cabinet/resign:${authUser.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, resignSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { positionId } = parsed.data;

    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    const positionDef = getCabinetPositions(countryId).find((p) => p.id === positionId);
    if (!positionDef) {
      return errorResponse(400, "Invalid positionId");
    }

    const db = await getDb();

    const myCharacter = await charactersCollection(db).findOne(
      { userId: new ObjectId(authUser.userId) },
      { projection: { _id: 1 } }
    );
    if (!myCharacter) {
      return errorResponse(403, "Only a sitting cabinet member can resign");
    }

    const member = await cabinetMembersCollection(db).findOne(
      { countryId, positionId },
      { projection: { _id: 1, characterId: 1 } }
    );
    // NPP-held seats have no player holder, and another player's seat is not
    // the caller's to give up.
    if (!member || !member.characterId || !member.characterId.equals(myCharacter._id)) {
      return errorResponse(403, "You do not hold this cabinet seat");
    }

    // Guarded by _id plus holder: a concurrent fire or resignation wins, and
    // the loser reports a conflict instead of clearing an office it never held.
    const removed = await cabinetMembersCollection(db).deleteOne({
      _id: member._id,
      characterId: myCharacter._id,
    });
    if (removed.deletedCount === 0) {
      return errorResponse(409, "That seat changed. Refresh and try again.");
    }

    const now = new Date();
    await charactersCollection(db).updateOne(
      {
        _id: myCharacter._id,
        "currentOffice.type": { $in: CABINET_OFFICE_TYPES },
        "currentOffice.positionId": positionId,
      },
      { $set: { currentOffice: null, updatedAt: now } }
    );

    return NextResponse.json({
      success: true,
      message: `You have resigned as ${positionDef.name}`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
