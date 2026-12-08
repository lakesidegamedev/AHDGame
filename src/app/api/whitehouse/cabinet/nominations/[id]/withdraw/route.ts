/**
 * POST /api/whitehouse/cabinet/nominations/[id]/withdraw — President withdraws nomination
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseObjectId } from "@/lib/utils/objectId";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { createNotification } from "@/lib/notifications";
import { getCabinetPositionById } from "@/lib/constants";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

// POST /api/whitehouse/cabinet/nominations/[id]/withdraw — President withdraws an active cabinet nomination and notifies the nominee.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const nominationOid = parseObjectId(id);
    if (!nominationOid) {
      return errorResponse(400, "Invalid nomination ID");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(
      `api/whitehouse/cabinet/nominations/[id]/withdraw:${authUser.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const now = new Date();

    const nomination = await cabinetNominationsCollection(db).findOne({
      _id: nominationOid,
      status: { $in: ["active", "proposed"] },
    });
    if (!nomination) {
      return errorResponse(404, "Nomination not found or already resolved");
    }

    const presidentOfficial = await electedOfficialsCollection(db).findOne({
      countryId: "US",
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
      return errorResponse(403, "Only the President can withdraw nominations");
    }

    await cabinetNominationsCollection(db).updateOne(
      { _id: nominationOid },
      { $set: { status: "withdrawn", updatedAt: now } }
    );

    const posName = getCabinetPositionById(nomination.positionId)?.name ?? nomination.positionId;
    const nomineeChar = nomination.nomineeCharacterId
      ? await charactersCollection(db).findOne(
          { _id: nomination.nomineeCharacterId },
          { projection: { userId: 1 } }
        )
      : null;
    if (nomineeChar?.userId) {
      await createNotification({
        userId: nomineeChar.userId,
        type: "system",
        title: "Nomination Withdrawn",
        message: `Your nomination for ${posName} was withdrawn by the President.`,
        metadata: { nominationId: nominationOid.toString(), type: "cabinet_nomination_withdrawn" },
      });
    }

    return NextResponse.json({
      success: true,
      message: "Nomination withdrawn",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
