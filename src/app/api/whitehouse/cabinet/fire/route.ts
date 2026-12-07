/**
 * POST /api/whitehouse/cabinet/fire — President fires a cabinet member
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import { createNotification } from "@/lib/notifications";
import type { CabinetMember } from "@/lib/db/types/cabinet";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";

const fireSchema = z.object({
  // positionId validated against the resolved country's positions in the handler.
  positionId: z.string().min(1, "positionId required"),
});

// POST /api/whitehouse/cabinet/fire — President fires a cabinet member from their position and notifies them.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(`api/whitehouse/cabinet/fire:${authUser.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, fireSchema);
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
      return errorResponse(403, "Only the President can fire cabinet members");
    }

    const member = await cabinetMembersCollection(db).findOne({
      countryId,
      positionId,
    });
    if (!member) {
      return errorResponse(404, "No cabinet member in that position");
    }

    await cabinetMembersCollection(db).deleteOne({ _id: member._id });

    const posName = positionDef.name;

    const firedChar = member.characterId
      ? await charactersCollection(db).findOne(
          { _id: member.characterId },
          { projection: { userId: 1 } }
        )
      : null;
    if (firedChar?.userId) {
      await createNotification({
        userId: firedChar.userId,
        type: "system",
        title: "Removed from Cabinet",
        message: `You were removed from ${posName} by the President.`,
        metadata: { positionId, type: "cabinet_fired" },
      });
    }

    return NextResponse.json({
      success: true,
      message: `${member.characterName} removed from ${posName}`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
