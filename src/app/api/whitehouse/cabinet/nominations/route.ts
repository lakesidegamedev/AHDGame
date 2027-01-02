/**
 * POST /api/whitehouse/cabinet/nominations — President proposes a cabinet nomination
 */
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";

import { NextResponse } from "next/server";
import { ObjectId, type OptionalId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { z } from "zod";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { CONGRESS_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isActiveCabinetNominationDuplicateKey } from "@/lib/elections/duplicateKey";
import { getGameTime } from "@/lib/time/gameTime";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { isSeatActive } from "@/lib/cabinet/rosterEra";
import { getLiveGameYear, getManuallyEnabledSeats } from "@/lib/cabinet/liveGameYear";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { senateConfirmsCabinet } from "@/lib/cabinet/actingEligibility";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

const VOTING_DURATION_HOURS = 24;
const VOTING_DURATION_MS = VOTING_DURATION_HOURS * 60 * 60 * 1000;

const proposeNominationSchema = z
  .object({
    // positionId is validated against the resolved country's cabinet positions
    // inside the handler (the set is country-specific), not here.
    positionId: z.string().min(1, "positionId required"),
    nomineeCharacterId: schemas.objectId.optional(),
    nomineeNppId: schemas.objectId.optional(),
  })
  .refine((v) => Boolean(v.nomineeCharacterId) !== Boolean(v.nomineeNppId), {
    message: "Provide exactly one of nomineeCharacterId or nomineeNppId",
  });

// POST /api/whitehouse/cabinet/nominations — President proposes a cabinet nomination and opens a 24-hour Senate confirmation vote.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const limit = checkRateLimit(
      `cabinet:${authUser.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, proposeNominationSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { positionId, nomineeCharacterId, nomineeNppId } = parsed.data;

    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    const positionDef = getCabinetPositions(countryId).find((p) => p.id === positionId);
    if (!positionDef) {
      return errorResponse(400, "Invalid positionId");
    }

    const db = await getDb();
    const now = new Date();

    // Era gating: a seat outside its yearEnabled/yearRetired range cannot be
    // nominated for (hidden client-side too, but the server is the authority).
    // Manually enabled seats included: a create_department bill brings a seat
    // into existence regardless of era, and the roster the UI renders from
    // already honours that. Without it the page offers a seat this route then
    // refuses.
    if (!isSeatActive(positionDef, await getLiveGameYear(db), await getManuallyEnabledSeats(db))) {
      return errorResponse(400, "This cabinet position does not exist in the current era");
    }

    // Must be President (player character only — no NPP)
    const presidentOfficial = await electedOfficialsCollection(db).findOne({
      countryId,
      officeType: "president",
      characterId: { $ne: null },
    });
    if (!presidentOfficial?.characterId) {
      return errorResponse(400, "No President in office");
    }

    const myCharacter = await charactersCollection(db).findOne(
      {
        userId: new ObjectId(authUser.userId),
      },
      { projection: { _id: 1, countryId: 1, name: 1 } }
    );
    if (!myCharacter || !presidentOfficial.characterId.equals(myCharacter._id)) {
      return errorResponse(403, "Only the President can propose cabinet nominations");
    }

    // Nominee is either a player character (has userId) or an NPP of this
    // country. Follows the FOMC/SCOTUS nominee pattern.
    let nomineeOid: ObjectId | null = null;
    let nomineeNppOid: ObjectId | null = null;
    let nomineeName: string;
    let nomineeParty: string | undefined;
    let nomineeUserId: ObjectId | undefined;
    if (nomineeCharacterId) {
      try {
        nomineeOid = new ObjectId(nomineeCharacterId);
      } catch {
        return errorResponse(400, "Invalid nomineeCharacterId");
      }
      const nominee = await charactersCollection(db).findOne(
        { _id: nomineeOid },
        { projection: { countryId: 1, userId: 1, name: 1, party: 1 } }
      );
      if (!nominee) {
        return errorResponse(404, "Nominee character not found");
      }
      if (!nominee.userId) {
        return errorResponse(400, "Only player characters can be nominated");
      }
      if (nominee.countryId !== countryId) {
        return errorResponse(400, "Nominee must be a politician of this country");
      }

      if (
        (await getIncompatibleOfficeHolders(db, "cabinet", [nomineeOid])).has(nomineeOid.toString())
      ) {
        return errorResponse(
          400,
          "Leave the incompatible cabinet or central bank role before nomination"
        );
      }
      nomineeName = nominee.name;
      nomineeParty = nominee.party;
      nomineeUserId = nominee.userId;
    } else {
      try {
        nomineeNppOid = new ObjectId(nomineeNppId);
      } catch {
        return errorResponse(400, "Invalid nomineeNppId");
      }
      const npp = await nppsCollection(db).findOne(
        { _id: nomineeNppOid },
        { projection: { countryId: 1, name: 1, party: 1 } }
      );
      if (!npp) {
        return errorResponse(404, "Nominee NPP not found");
      }
      if (npp.countryId != null && npp.countryId !== countryId) {
        return errorResponse(400, "Nominee must be a politician of this country");
      }
      nomineeName = npp.name;
      nomineeParty = npp.party;
    }

    // Withdraw any existing active/proposed nomination for this position in
    // this country. Seat ids repeat across countries, so this must stay scoped
    // to the country being appointed.
    await cabinetNominationsCollection(db).updateMany(
      { countryId, positionId, status: { $in: ["active", "proposed", "awaiting_choice"] } },
      { $set: { status: "withdrawn", updatedAt: now } }
    );

    // Anchor votingEndsAt to the game clock so it agrees with votingEndsOnTurn
    // and with the readers (lifecycle + vote routes) that compare against game time.
    //
    // A seat the executive fills alone (appointedWithoutConfirmation), or any
    // seat in a country whose upper chamber cannot hold a confirmation vote,
    // opens no vote: the window closes on the current turn, so the lifecycle
    // seats the nominee at the next turn through the same install path as a
    // confirmation.
    const directAppointment =
      positionDef.appointedWithoutConfirmation === true || !senateConfirmsCabinet(countryId);
    const gameTimeForVote = await getGameTime();
    const votingEndsAt = directAppointment
      ? gameTimeForVote.effectiveNow
      : new Date(gameTimeForVote.effectiveNow.getTime() + VOTING_DURATION_MS);
    const votingEndsOnTurn = directAppointment
      ? gameTimeForVote.currentTurn
      : gameTimeForVote.currentTurn + VOTING_DURATION_HOURS;

    const nomination: Omit<CabinetNomination, "_id"> = {
      countryId: myCharacter.countryId,
      positionId,
      nomineeCharacterId: nomineeOid,
      nomineeNppId: nomineeNppOid,
      nomineeMode: nomineeNppOid ? "npp" : "character",
      nomineeCharacterName: nomineeName,
      nomineeParty,
      proposedByPresidentId: presidentOfficial.characterId,
      proposedByPresidentName: myCharacter.name,
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      votingStartedAt: now,
      votingEndsAt,
      votingEndsOnTurn,
      proposedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    let result;
    try {
      result =
        await cabinetNominationsCollection<OptionalId<CabinetNomination>>(db).insertOne(nomination);
    } catch (error) {
      if (isActiveCabinetNominationDuplicateKey(error)) {
        return errorResponse(409, "An active nomination for this cabinet position already exists");
      }
      throw error;
    }

    if (directAppointment) {
      if (nomineeUserId) {
        await createNotifications([
          {
            userId: nomineeUserId,
            type: "system",
            title: "Cabinet Appointment",
            message: `You have been appointed ${positionDef.name}. You take office at the next turn.`,
            metadata: {
              nominationId: result.insertedId.toString(),
              type: "cabinet_nomination_proposed",
            },
          },
        ]);
      }
      return NextResponse.json({
        success: true,
        nominationId: result.insertedId.toString(),
        message: `Appointed ${nomineeName} as ${positionDef.name}. No Senate vote is needed; they take office at the next turn.`,
      });
    }

    // Notify senators (player characters only)
    const senators = await electedOfficialsCollection(db)
      .find({ countryId, officeType: "senate", characterId: { $ne: null }, isNPP: { $ne: true } })
      .toArray();
    const senatorCharIds = senators.map((s) => s.characterId!).filter(Boolean);
    const senatorChars = await charactersCollection(db)
      .find({ _id: { $in: senatorCharIds } }, { projection: { _id: 1, userId: 1 } })
      .toArray();
    const posName = positionDef.name;
    const nominationId = result.insertedId.toString();
    // One batched insert instead of one round-trip per senator (Sentry N+1).
    const notifications: NotificationInput[] = senatorChars.map((c) => ({
      userId: c.userId,
      type: "system",
      title: "Cabinet Nomination",
      message: `President has nominated ${nomineeName} for ${posName}. Senate vote is open.`,
      metadata: { nominationId, type: "cabinet_nomination" },
    }));
    if (nomineeUserId) {
      notifications.push({
        userId: nomineeUserId,
        type: "system",
        title: "Cabinet Nomination",
        message: `You have been nominated for ${posName}. The Senate will vote on your confirmation.`,
        metadata: { nominationId, type: "cabinet_nomination_proposed" },
      });
    }
    await createNotifications(notifications);

    return NextResponse.json({
      success: true,
      nominationId: result.insertedId.toString(),
      message: `Nominated ${nomineeName} for ${posName}. Senate vote opens for 24 hours.`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
