/**
 * POST /api/whitehouse/scotus/nominate — President nominates a Justice for a vacant seat.
 *
 * Mirrors /api/whitehouse/cabinet/nominations (auth, president check, 24h
 * window) but accepts either an existing player character OR a generated NPP
 * "legal scholar" — no eligibility restriction on either path (#3598).
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { z } from "zod";
import { createNotification } from "@/lib/notifications";
import { CONGRESS_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { createJusticeNomination } from "@/lib/scotus/nominateJustice";
import { getGameState } from "@/lib/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

const nominateSchema = z.object({
  seatNumber: z.number().int().min(1).max(9),
  nomineeCharacterId: schemas.objectId.optional(),
  nomineeNppId: schemas.objectId.optional(),
  nppLegalScholarParty: z.string().min(1).optional(),
  rpInstantConfirm: z.boolean().optional(),
});

// POST /api/whitehouse/scotus/nominate — President nominates a player character or a generated NPP legal scholar for a vacant Court seat.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const limit = checkRateLimit(
      `scotus:${authUser.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, nominateSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { seatNumber, nomineeCharacterId, nomineeNppId, nppLegalScholarParty, rpInstantConfirm } =
      parsed.data;

    if (!nomineeCharacterId && !nomineeNppId && !nppLegalScholarParty) {
      return errorResponse(
        400,
        "Must supply nomineeCharacterId, nomineeNppId, or nppLegalScholarParty"
      );
    }

    const db = await getDb();
    const gameState = await getGameState(db);
    const rpMode = gameState?.regionMode === "rp";
    if (rpInstantConfirm && !rpMode) {
      return errorResponse(403, "Instant Supreme Court seating is only enabled in RP mode");
    }

    const presidentOfficial = await electedOfficialsCollection(db).findOne({
      countryId: "US",
      officeType: "president",
      characterId: { $ne: null },
    });
    if (!presidentOfficial?.characterId) {
      return errorResponse(400, "No President in office");
    }

    const myCharacter = await charactersCollection(db).findOne(
      { userId: new ObjectId(authUser.userId) },
      { projection: { _id: 1, name: 1 } }
    );
    if (!myCharacter || !presidentOfficial.characterId.equals(myCharacter._id)) {
      return errorResponse(403, "Only the President can nominate a Justice");
    }

    const result = await createJusticeNomination(db, {
      countryId: "US",
      seatNumber,
      proposedByPresidentId: presidentOfficial.characterId,
      proposedByPresidentName: myCharacter.name,
      rpInstantConfirm: rpInstantConfirm === true && rpMode,
      ...(nomineeCharacterId
        ? { nomineeCharacterId: new ObjectId(nomineeCharacterId) }
        : nomineeNppId
          ? { nomineeNppId: new ObjectId(nomineeNppId) }
          : { generateNppLegalScholar: { party: nppLegalScholarParty! } }),
    });

    if (!result.ok) {
      return errorResponse(400, result.error);
    }

    if (result.instantConfirmed) {
      return NextResponse.json({
        success: true,
        nominationId: result.nominationId.toString(),
        instantConfirmed: true,
        message: `Seated ${result.nomineeName} on Supreme Court seat #${seatNumber} (RP instant slot, logged).`,
      });
    }

    const senators = await electedOfficialsCollection(db)
      .find({
        countryId: "US",
        officeType: "senate",
        characterId: { $ne: null },
        isNPP: { $ne: true },
      })
      .toArray();
    const senatorCharIds = senators.map((s) => s.characterId!).filter(Boolean);
    const senatorChars = senatorCharIds.length
      ? await charactersCollection(db)
          .find({ _id: { $in: senatorCharIds } }, { projection: { _id: 1, userId: 1 } })
          .toArray()
      : [];
    for (const c of senatorChars) {
      await createNotification({
        userId: c.userId,
        type: "system",
        title: "Justice Nomination",
        message: `President has nominated ${result.nomineeName} for Supreme Court seat #${seatNumber}. Senate vote is open.`,
        metadata: { nominationId: result.nominationId.toString(), type: "scotus_nomination" },
      });
    }

    return NextResponse.json({
      success: true,
      nominationId: result.nominationId.toString(),
      message: `Nominated ${result.nomineeName} for Supreme Court seat #${seatNumber}. Senate vote opens for 24 hours.`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
